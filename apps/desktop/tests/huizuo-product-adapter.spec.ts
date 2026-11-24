import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { prepareHuizuoProductInputs, readHuizuoProductConfig, readHuizuoProductInput, verifyHuizuoProductInput } from '../scripts/huizuo-product-adapter.ts'
import { verifyHuizuoBuildArtifacts } from '../scripts/huizuo-build-artifacts.ts'
import { validateHuizuoVersionPolicy, verifyHuizuoClientBuildRecord } from '../scripts/package-huizuo.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { prepareDesktopProductProfile } from '../src/product-profile.ts'
import { readDesktopRuntime } from '../src/runtime-tree.ts'

const REPOSITORY = resolve(import.meta.dirname, '../../..')
const PRODUCT_CONFIG = join(REPOSITORY, 'apps/desktop/config/huizuo-product.json')
const productConfig = JSON.parse(readFileSync(PRODUCT_CONFIG, 'utf8')) as { employeeVersion: string; buildNumber: string }
const temporary: string[] = []
afterEach(() => { while (temporary.length > 0) rmSync(temporary.pop()!, { recursive: true, force: true }) })

function fixtureRoot(): string {
  const root = mkdtempSync(join(REPOSITORY, '.huizuo-adapter-test-'))
  temporary.push(root)
  return root
}

function put(path: string, contents: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, contents, { mode: 0o600 })
}

function copy(source: string, destination: string): void {
  mkdirSync(join(destination, '..'), { recursive: true })
  cpSync(source, destination, { recursive: true })
}

function makeRuntime(root: string): string {
  const runtime = join(root, 'runtime')
  for (const name of ['dsh', 'dsh-desktop-host']) {
    put(join(runtime, 'node_modules/@deepseek-ai', name, 'package.json'), JSON.stringify({ name: `@deepseek-ai/${name}`, version: '0.2.2-rc.1' }))
  }
  put(join(runtime, 'node_modules/@deepseek-ai/dsh/lib/typert.host.js'), 'export const schema = true\n')
  put(join(runtime, 'node_modules/@deepseek-ai/dsh/lib/typert.host.d.ts'), 'export declare const schema: boolean\n')
  put(join(runtime, 'node_modules/playwright-core/package.json'), JSON.stringify({ name: 'playwright-core', version: '1.61.1', main: 'index.js' }))
  put(join(runtime, 'node_modules/playwright-core/index.js'), 'exports.chromium = {}\n')
  put(join(runtime, 'node_modules/playwright-core/index.mjs'), 'export const chromium = {}\n')
  put(join(runtime, 'desktop-runtime.json'), JSON.stringify({
    schemaVersion: 1, release: { schemaVersion: 1, version: '0.2.2-rc.1', hostProtocolVersion: 4, nodeVersion: '24.19.0', pnpmVersion: '11.7.0' },
    platform: 'darwin', arch: 'arm64',
    sharedPackages: ['dsh', 'dsh-desktop-host'].map(name => ({ name: `@deepseek-ai/${name}`, version: '0.2.2-rc.1', path: `node_modules/@deepseek-ai/${name}` })), files: [],
  }))
  return runtime
}

function makeSources(root: string): void {
  if (existsSync(join(root, 'app'))) return
  put(join(root, 'package.json'), JSON.stringify({ name: 'fixture-source', version: '0.2.2-rc.1' }))
  put(join(root, 'app/electron-membership-startup.mjs'), 'export {}\n')
  put(join(root, 'app/agent-host/lib/source.mjs'), 'export const delivered = true\n')
  put(join(root, 'app/input/packages/dsh-platform-publish/package.json'), JSON.stringify({ name: '@baishang-ai/dsh-platform-publish', dependencies: { 'playwright-core': '1.61.1' } }))
  put(join(root, 'app/input/packages/dsh-platform-publish/lib/dependency-probe.mjs'), "export async function load() { return import('playwright-core') }\n")
  copy(join(REPOSITORY, 'app/agent-host/lib/profile-paths.mjs'), join(root, 'app/agent-host/lib/profile-paths.mjs'))
  copy(join(REPOSITORY, 'app/input/config/contracts'), join(root, 'app/input/config/contracts'))
  copy(join(REPOSITORY, 'app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json'), join(root, 'app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json'))
  mkdirSync(join(root, 'app/input/preset/skills/example'), { recursive: true })
  writeFileSync(join(root, 'app/input/preset/skills/example/SKILL.md'), '---\nname: example\ndescription: Packaging-only skill.\n---\n# Example\n', { mode: 0o444 })
  put(join(root, 'packages/harness-membership/package.json'), JSON.stringify({ name: '@horizon/harness-membership', version: '0.11.28' }))
  put(join(root, 'packages/harness-membership/dist/index.js'), 'export const harnessMembership = true\n')
  put(join(root, 'packages/dsh-horizon-membership-rc2/package.json'), JSON.stringify({ name: '@baishang-ai/dsh-horizon-membership-rc2', version: '0.1.1' }))
  put(join(root, 'packages/dsh-horizon-membership-rc2/dist/index.js'), 'export const horizonMembership = true\n')
  for (const name of ['dsh-character-settings', 'dsh-local-materials-settings', 'dsh-media-runtime-darwin-arm64', 'dsh-ui-copy']) {
    put(join(root, 'app/input/packages', name, 'package.json'), JSON.stringify({ name: `@baishang-ai/${name}`, version: '0.1.0' }))
  }
  put(join(root, 'packages/browser-use/browser-use/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-browser-use', version: '0.2.2-rc.1' }))
  put(join(root, 'apps/desktop-host/lib/index.js'), 'export {}\n')
  put(join(root, 'apps/web/dist/index.html'), '<!doctype html><title>Fixture</title>\n')
  put(join(root, 'apps/web/dist/assets/index.js'), 'export {}\n')
  put(join(root, 'apps/desktop/config/huizuo-product.json'), '{}\n')
  put(join(root, 'apps/desktop/src/huizuo-product-adapter.ts'), 'export {}\n')
  copy(join(REPOSITORY, 'apps/desktop/resources/profile-templates'), join(root, 'apps/desktop/resources/profile-templates'))
  put(join(root, 'vendor/cordis/package.json'), JSON.stringify({ name: '@deepseek-ai/cordis', version: '4.0.4' }))
  symlinkSync(relative(join(root, 'app/input'), join(root, 'packages/harness-membership')), join(root, 'app/input/membership'), 'dir')
  mkdirSync(join(root, 'app/node_modules/@horizon'), { recursive: true })
  symlinkSync(join(root, 'packages/harness-membership'), join(root, 'app/node_modules/@horizon/harness-membership'), 'dir')
  put(join(root, 'apps/desktop/.desktop-build/cache/must-not-copy.txt'), 'mutable cache\n')
}

function manifest(root: string): { path: string; sha256: string } {
  makeSources(root)
  const rows: string[] = []
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (['node_modules', '.desktop-build'].includes(entry.name)) continue
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path)
      else {
        const name = relative(root, path).split('/').join('/')
        const digest = createHash('sha256').update(entry.isSymbolicLink() ? readlinkSync(path) : readFileSync(path)).digest('hex')
        rows.push(`${entry.isSymbolicLink() ? 'link' : 'file'}\t${digest}\t${name}`)
      }
    }
  }
  for (const name of ['app', 'packages', 'apps', 'vendor']) visit(join(root, name))
  const packageBytes = readFileSync(join(root, 'package.json'))
  rows.push(`file\t${createHash('sha256').update(packageBytes).digest('hex')}\tpackage.json`)
  const contents = rows.sort().join('\n') + '\n'
  const path = join(root, 'source-manifest.tsv')
  writeFileSync(path, contents, { mode: 0o600 })
  return { path, sha256: createHash('sha256').update(contents).digest('hex') }
}

function artifactManifest(root: string): string {
  manifest(root)
  const pin = (path: string) => ({ path, bytes: statSync(join(root, path)).size, sha256: createHash('sha256').update(readFileSync(join(root, path))).digest('hex') })
  const projects = Object.fromEntries(['harness-membership', 'dsh-horizon-membership-rc2'].map(name => {
    const project = `packages/${name}`
    put(join(root, project, 'src/index.ts'), `export const source = '${name}'\n`)
    put(join(root, project, 'tsconfig.json'), '{"compilerOptions":{"rootDir":"src","outDir":"dist"}}\n')
    put(join(root, project, 'dist/index.d.ts'), 'export declare const value: boolean\n')
    const sourceInputs = ['src/index.ts', 'tsconfig.json', 'package.json'].map(path => pin(`${project}/${path}`))
    const outputs = ['dist/index.d.ts', 'dist/index.js'].map(path => pin(`${project}/${path}`))
    return [project, { sourceInputs, outputs }]
  }))
  const log = join(root, 'normal-build.log')
  put(log, 'PASS membership dist\n11 passed, 0 failed, 0 skipped\n')
  manifest(root)
  const path = join(root, 'build-artifacts.json')
  writeFileSync(path, JSON.stringify({ schema: 'huizuo-build-artifact-manifest.v2',
    build: { command: 'pnpm run build', log, logSha256: createHash('sha256').update(readFileSync(log)).digest('hex') },
    membershipProjects: projects, entries: Object.values(projects).flatMap(project => project.outputs) }))
  return path
}

function assemble(root: string, helperApp?: string, configPath?: string, buildArtifactManifestPath?: string, runtimeRoot = makeRuntime(root)) {
  const source = existsSync(join(root, 'source-manifest.tsv')) ? { path: join(root, 'source-manifest.tsv') } : manifest(root)
  return prepareHuizuoProductInputs({
    target: { platform: 'darwin', arch: 'arm64' }, runtimeRoot,
    outputRoot: join(root, 'apps/desktop/.desktop-build/targets/mac-arm64/huizuo-product-input'),
    sourceManifestPath: source.path, sourceRoot: root, appRoot: join(root, 'app'), packagesRoot: join(root, 'packages'),
    appsRoot: join(root, 'apps'), vendorRoot: join(root, 'vendor'),
    templatesRoot: join(root, 'apps/desktop/resources/profile-templates'), ...(helperApp === undefined ? {} : { helperApp }),
    ...(configPath === undefined ? {} : { configPath }), ...(buildArtifactManifestPath === undefined ? {} : { buildArtifactManifestPath }),
  })
}

describe('Huizuo normal product adapter', () => {
  it.each(['missing', 'version-drift', 'missing-entry', 'missing-esm-entry'])('rejects a publishing runtime with %s', (failure) => {
    const root = fixtureRoot(), runtime = makeRuntime(root)
    const dependency = join(runtime, 'node_modules/playwright-core')
    if (failure === 'missing') rmSync(dependency, { recursive: true })
    else if (failure === 'missing-entry') unlinkSync(join(dependency, 'index.js'))
    else if (failure === 'missing-esm-entry') unlinkSync(join(dependency, 'index.mjs'))
    else put(join(dependency, 'package.json'), JSON.stringify({ name: 'playwright-core', version: '9.0.0', main: 'index.js' }))
    expect(() => assemble(root, undefined, undefined, undefined, runtime)).toThrow(/publishing dependency/u)
  })

  it('loads the real pinned Playwright consumer from the assembled plugin location without a browser', async () => {
    const root = fixtureRoot(), runtime = makeRuntime(root)
    const dependency = join(runtime, 'node_modules/playwright-core')
    rmSync(dependency, { recursive: true })
    copy(join(REPOSITORY, 'node_modules/.pnpm/playwright-core@1.61.1/node_modules/playwright-core'), dependency)
    const { environment } = assemble(root, undefined, undefined, undefined, runtime)
    const entry = join(environment.HUIZUO_PRODUCT_INPUT!, 'resources/baishang-entry')
    const require = createRequire(join(entry, 'app/input/packages/dsh-platform-publish/lib/adapters/cdp-session.js'))
    const modulePath = require.resolve('playwright-core')
    const probe = await import(pathToFileURL(join(entry, 'app/input/packages/dsh-platform-publish/lib/dependency-probe.mjs')).href)
    const api = await probe.load()
    expect(typeof api.chromium.connectOverCDP).toBe('function')
    expect(JSON.parse(readFileSync(require.resolve('playwright-core/package.json'), 'utf8')).version).toBe('1.61.1')
    expect(modulePath.startsWith(join(entry, 'core/node_modules/playwright-core/'))).toBe(true)
    const descriptor = readDesktopRuntime(entry, true)
    expect(descriptor.files.some(file => file.path === 'core/node_modules/playwright-core/index.js')).toBe(true)
  })

  it('assembles the default layout and binds product, native, builder, and runtime inputs', async () => {
    const root = fixtureRoot()
    const source = manifest(root)
    const expectedBuildId = `huizuo-source-${source.sha256.slice(0, 12)}`
    const { environment, audit } = assemble(root)
    const inputRoot = environment.HUIZUO_PRODUCT_INPUT!
    const entryRoot = join(inputRoot, 'resources', 'baishang-entry')
    expect(statSync(join(root, 'app/input/preset/skills/example/SKILL.md')).mode & 0o200).toBe(0)
    expect(statSync(join(entryRoot, 'app/input/preset/skills/example/SKILL.md')).mode & 0o200).not.toBe(0)
    const releaseInfo = JSON.parse(readFileSync(join(inputRoot, 'resources/release-info.json'), 'utf8')) as Record<string, unknown>
    const descriptor = readDesktopRuntime(entryRoot, true)
    expect(releaseInfo).toMatchObject({ employee_version: productConfig.employeeVersion, core_version: '0.2.2-rc.1', buildNumber: productConfig.buildNumber,
      productName: '汇作AI', appId: 'ai.baishang.desktop', buildId: expectedBuildId, sourceRevision: `sha256:${source.sha256}` })
    expect(descriptor.execution?.buildId).toBe(expectedBuildId)
    expect(descriptor.files.some(file => file.path === 'core/apps/desktop-host/lib/index.js')).toBe(true)
    expect(descriptor.files.some(file => file.path === 'core/apps/web/dist/index.html')).toBe(true)
    expect(descriptor.files.some(file => file.path === 'core/apps/web/dist/assets/index.js')).toBe(true)
    const { serveWebDocument } = await import('../src/web-document.ts')
    const document = await serveWebDocument(new Request('dsh-app://app/'), join(entryRoot, 'core/apps/web/dist'))
    expect(document.status).toBe(200)
    expect(await document.text()).toContain('Fixture')
    expect(descriptor.files.some(file => file.path === 'core/node_modules/@deepseek-ai/dsh/lib/typert.host.js')).toBe(true)
    expect(descriptor.files.some(file => file.path === 'core/node_modules/@deepseek-ai/dsh/lib/typert.host.d.ts')).toBe(true)
    expect(descriptor.links?.some(link => link.path === 'app/input/membership' && link.resolvedTarget === 'core/packages/harness-membership')).toBe(true)
    expect(readlinkSync(join(entryRoot, 'app/node_modules'))).toBe('../core/node_modules')
    expect(descriptor.links?.some(link => link.path === 'app/node_modules' && link.resolvedTarget === 'core/node_modules')).toBe(true)
    expect(descriptor.links?.some(link => link.path === 'core/node_modules/@horizon/harness-membership' && link.resolvedTarget === 'core/packages/harness-membership')).toBe(true)
    expect(descriptor.links?.some(link => link.path === 'core/node_modules/@baishang-ai/dsh-horizon-membership-rc2' && link.resolvedTarget === 'core/packages/dsh-horizon-membership-rc2')).toBe(true)
    expect(readlinkSync(join(entryRoot, 'packages'))).toBe('core/packages')
    expect(readlinkSync(join(entryRoot, 'vendor'))).toBe('core/vendor')
    expect(readFileSync(join(entryRoot, 'core/packages/harness-membership/dist/index.js'), 'utf8')).toContain('harnessMembership')
    expect(readFileSync(join(entryRoot, 'core/packages/dsh-horizon-membership-rc2/dist/index.js'), 'utf8')).toContain('horizonMembership')
    for (const name of ['dsh-character-settings', 'dsh-local-materials-settings', 'dsh-media-runtime-darwin-arm64', 'dsh-ui-copy']) {
      expect(descriptor.links?.some(link => link.path === `core/node_modules/@baishang-ai/${name}` && link.resolvedTarget === `app/input/packages/${name}`)).toBe(true)
    }
    expect(descriptor.links?.some(link => link.path === 'core/node_modules/@deepseek-ai/dsh-browser-use' && link.resolvedTarget === 'core/packages/browser-use/browser-use')).toBe(true)
    expect(existsSync(join(entryRoot, 'core/apps/desktop/.desktop-build'))).toBe(false)
    expect(audit.environment.nativeSigning).toBe('PENDING_CODEX')
    expect(audit.files.productIconPng!.sha256).toBe('7d3ef406eadb0ab6ff2ff543c89764a61d5f824950b2194f4e73694686347ceb')
    expect(audit.files.productIconIcns!.sha256).toBe('d27fc563febfd53ee5bfa6de3b72cc3e48092fa4083d1b19a6256c8a9f1f5ef1')
    expect(readFileSync(join(inputRoot, 'resources/icon.png')).equals(readFileSync(join(REPOSITORY, 'apps/desktop/resources/BaishangAI.png')))).toBe(true)
    expect(readFileSync(join(inputRoot, 'resources/icon.icns')).equals(readFileSync(join(REPOSITORY, 'apps/desktop/resources/BaishangAI.icns')))).toBe(true)
    expect(audit.files.compilerReceipt!.sha256).toBe('51a5824949a43ab7a7cba12fe06ecfd3c41bfd96d7c2b67996de1bcfd1c64e43')
    expect(audit.files.nativeHelperPlist!.sha256).toBe('bb1805a58a9e295dc2d8fda7b1cb351bd1c493c11882a33a62c35dbdcad1f86a')
    expect(audit.files.nativeHelperProvisioningProfile!.sha256).toBe('f70d6718c0ff85ab4fc71136193d58836d7a8c1716398e42d9d4adbfe662a9a3')
    expect(existsSync(join(inputRoot, 'helpers/BaishangMembershipStore.app/Contents/embedded.provisionprofile'))).toBe(true)
    expect((await verifyHuizuoProductInput(inputRoot)).environment.buildId).toBe(expectedBuildId)

    const builder = createElectronBuilderConfig({ ...environment, DSH_DESKTOP_APP_ID: 'ai.baishang.desktop',
      DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64', DSH_DESKTOP_UNSIGNED: '1' })
    expect(builder).toMatchObject({ appId: 'ai.baishang.desktop', productName: '汇作AI',
      electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false },
      extraMetadata: { huizuoMembership: true, huizuoDisplayVersion: productConfig.employeeVersion, huizuoBuildNumber: productConfig.buildNumber, huizuoBuildId: expectedBuildId },
      extraFiles: [{ from: join(inputRoot, 'helpers/BaishangMembershipStore.app'), to: 'Helpers/BaishangMembershipStore.app' }],
      mac: { minimumSystemVersion: '15.0', extendInfo: {
        CFBundleIdentifier: 'ai.baishang.desktop', CFBundleName: '汇作AI', CFBundleDisplayName: '汇作AI',
        CFBundleExecutable: '汇作AI', CFBundleShortVersionString: productConfig.employeeVersion, CFBundleVersion: productConfig.buildNumber,
      } },
    })
    expect(builder.artifactName.startsWith('huizuo-')).toBe(true)
    const productMac = builder.mac as typeof builder.mac & { icon: string }
    expect(productMac.icon).toBe(audit.environment.iconIcns)
    expect(builder.mac.identity).toBeNull()
    const upstream = createElectronBuilderConfig({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness', DSH_DESKTOP_UNSIGNED: '1' })
    const upstreamMac = upstream.mac as typeof upstream.mac & { icon: string }
    expect(upstreamMac.icon).toContain('icon-macos.png')
    expect(builder.mac.signIgnore).toContain('/Contents/Helpers/BaishangMembershipStore.app(?:/|$)')
    expect(builder.mac.signIgnore).not.toContain('/Contents/Resources/baishang-entry(?:/|$)')
    expect(builder.extraResources.map(resource => resource.to)).toEqual(expect.arrayContaining(['release-info.json', 'baishang-entry', 'profile-templates']))
    const aboutIcon = builder.extraResources.find(resource => resource.to === 'icon.png')
    expect(aboutIcon?.from).toBe(audit.environment.iconPng)
    expect(readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')).toContain("join(process.resourcesPath, 'icon.png')")
    cpSync(entryRoot, join(root, 'app-output/resources/baishang-entry'), { recursive: true, verbatimSymlinks: true })
    copy(join(inputRoot, 'resources/icon.icns'), join(root, 'app-output/resources/icon.icns'))
    copy(join(inputRoot, 'resources/icon.png'), join(root, 'app-output/resources/icon.png'))
    await builder.afterPack({ appOutDir: join(root, 'app-output'), packager: { getResourcesDir: () => join(root, 'app-output/resources') } } as never)
    copy(join(REPOSITORY, 'apps/desktop/resources/icon-windows.png'), join(root, 'app-output/resources/icon.png'))
    await expect(builder.afterPack({ appOutDir: join(root, 'app-output'), packager: { getResourcesDir: () => join(root, 'app-output/resources') } } as never)).rejects.toThrow('packaged product PNG differs')
    put(join(entryRoot, 'app/agent-host/lib/profile-paths.mjs'), 'tampered runtime bytes\n')
    await expect(verifyHuizuoProductInput(inputRoot)).rejects.toThrow('integrity verification failed')

    const fresh = fixtureRoot()
    const freshInput = assemble(fresh).environment.HUIZUO_PRODUCT_INPUT!
    const dshHome = join(fresh, 'harness')
    const profileDir = join(dshHome, 'profiles/desktop')
    const workspace = join(fresh, 'workspace')
    mkdirSync(profileDir, { recursive: true, mode: 0o700 })
    mkdirSync(workspace, { recursive: true, mode: 0o700 })
    await prepareDesktopProductProfile(profileDir, { resourcesRoot: join(freshInput, 'resources'),
      entryRoot: join(freshInput, 'resources/baishang-entry'), dshHome, workspaceRoot: workspace })
    expect(readFileSync(join(profileDir, 'baishang-product.patch.yml'), 'utf8')).toContain(productConfig.employeeVersion)
  })

  it('accepts the next product version with its matching build number and rejects a mismatched number', () => {
    const config = { ...JSON.parse(readFileSync(PRODUCT_CONFIG, 'utf8')), employeeVersion: '0.2.2.1.106', buildNumber: '106' }
    const path = join(fixtureRoot(), 'next-config.json')
    put(path, JSON.stringify(config))
    expect(readHuizuoProductConfig(path)).toMatchObject({ employeeVersion: '0.2.2.1.106', buildNumber: '106' })
    put(path, JSON.stringify({ ...config, buildNumber: '105' }))
    expect(() => readHuizuoProductConfig(path)).toThrow('product config is invalid')
  })

  it('verifies the selected config and rejects alternate policy bindings', () => {
    const root = fixtureRoot()
    const policyPath = resolve(REPOSITORY, 'apps/desktop/config/huizuo-version-policy.json')
    expect(validateHuizuoVersionPolicy(policyPath).sha256).toBe(createHash('sha256').update(readFileSync(policyPath)).digest('hex'))
    const config = JSON.parse(readFileSync(join(REPOSITORY, 'apps/desktop/config/huizuo-product.json'), 'utf8')) as { sourceVersionPolicySha256: string }
    config.sourceVersionPolicySha256 = '0'.repeat(64)
    const alternate = join(root, 'alternate-config.json')
    writeFileSync(alternate, JSON.stringify(config))
    expect(() => validateHuizuoVersionPolicy(policyPath, alternate)).toThrow('external version-policy hash differs')
  })

  it('rejects upstream SemVer leaking into the product client display metadata', () => {
    const root = fixtureRoot()
    const recordPath = join(root, '.dsh-build/client-build-environment.json')
    put(recordPath, JSON.stringify({ formatVersion: 1, environment: {
      DSH_CLIENT_VERSION: '0.2.2-rc.1', DSH_CLIENT_BUILD_NUMBER: productConfig.buildNumber,
    } }))
    expect(() => verifyHuizuoClientBuildRecord(root)).toThrow('product client build version or build number differs')
    put(recordPath, JSON.stringify({ formatVersion: 1, environment: {
      DSH_CLIENT_VERSION: productConfig.employeeVersion, DSH_CLIENT_BUILD_NUMBER: productConfig.buildNumber,
    } }))
    expect(verifyHuizuoClientBuildRecord(root)).toEqual({ version: productConfig.employeeVersion, buildNumber: productConfig.buildNumber })
  })

  it('binds complete membership compiler inputs and outputs into the final runtime descriptor', () => {
    const root = fixtureRoot()
    const artifacts = artifactManifest(root)
    const { environment, audit } = assemble(root, undefined, undefined, artifacts)
    expect(audit.buildArtifacts).toMatchObject({ path: artifacts, sourceRoot: root })
    expect(readHuizuoProductInput(environment.HUIZUO_PRODUCT_INPUT!).buildArtifacts?.sha256).toBe(audit.buildArtifacts?.sha256)
    const descriptor = readDesktopRuntime(audit.environment.entryRoot, true)
    for (const project of Object.values(JSON.parse(readFileSync(artifacts, 'utf8')).membershipProjects) as { outputs: { path: string, sha256: string }[] }[]) {
      for (const output of project.outputs) expect(descriptor.files.some(file => file.path === `core/${output.path}` && file.sha256 === output.sha256)).toBe(true)
    }
  })

  it.each(['missing', 'extra', 'pollution', 'source-drift'] as const)('rejects membership dist %s', kind => {
    const root = fixtureRoot()
    const artifacts = artifactManifest(root)
    const target = join(root, 'packages/harness-membership/dist/index.js')
    if (kind === 'missing') unlinkSync(target)
    if (kind === 'extra') put(join(root, 'packages/harness-membership/dist/extra.js'), 'export {}\n')
    if (kind === 'pollution') put(target, 'export const polluted = true\n')
    if (kind === 'source-drift') put(join(root, 'packages/harness-membership/src/index.ts'), 'export const drift = true\n')
    expect(() => verifyHuizuoBuildArtifacts(artifacts, root)).toThrow(kind === 'source-drift' ? 'membership TypeScript input differs' : 'membership dist set or bytes differ')
  })

  it('rejects post-assembly membership manifest or dist changes', () => {
    const root = fixtureRoot()
    const artifacts = artifactManifest(root)
    const { environment } = assemble(root, undefined, undefined, artifacts)
    put(join(root, 'packages/harness-membership/dist/index.js'), 'export const polluted = true\n')
    expect(() => readHuizuoProductInput(environment.HUIZUO_PRODUCT_INPUT!)).toThrow('membership dist set or bytes differ')
  })

  it.each(['content', 'link', 'missing'] as const)('rejects a stale source manifest after %s changes', kind => {
    const root = fixtureRoot()
    assemble(root)
    if (kind === 'content') put(join(root, 'app/electron-membership-startup.mjs'), 'changed after manifest\n')
    if (kind === 'missing') unlinkSync(join(root, 'packages/harness-membership/package.json'))
    if (kind === 'link') {
      unlinkSync(join(root, 'app/input/membership'))
      symlinkSync(join(root, 'vendor/cordis'), join(root, 'app/input/membership'), 'dir')
    }
    expect(() => assemble(root)).toThrow('source manifest entry differs')
  })

  it('rejects a consumed source omitted from the manifest and a new unlisted source', () => {
    const omitted = fixtureRoot()
    assemble(omitted)
    const manifestPath = join(omitted, 'source-manifest.tsv')
    const lines = readFileSync(manifestPath, 'utf8').split('\n').filter(line => !line.endsWith('\tapp/electron-membership-startup.mjs')
      && !line.endsWith('\tapp/agent-host/lib/source.mjs'))
    writeFileSync(manifestPath, lines.join('\n') + '\n')
    expect(() => assemble(omitted)).toThrow('unlisted source input: app/agent-host/lib/source.mjs')

    const added = fixtureRoot()
    assemble(added)
    put(join(added, 'app/new-unlisted-source.mjs'), 'export {}\n')
    expect(() => assemble(added)).toThrow('unlisted source input: app/new-unlisted-source.mjs')

    const changed = fixtureRoot()
    assemble(changed)
    put(join(changed, 'app/agent-host/lib/source.mjs'), 'export const delivered = false\n')
    expect(() => assemble(changed)).toThrow('source manifest entry differs: app/agent-host/lib/source.mjs')
  })

  it('binds all five final profile templates and rejects tampering or missing files', () => {
    const root = fixtureRoot()
    const { environment, audit } = assemble(root)
    expect(Object.keys(audit.profileTemplates)).toEqual(['profile-cordis.patch.yml', 'profile-cordis.yml',
      'profile-package.json', 'profile-pnpm-workspace.yaml', 'profile-source-roots.json'])
    const inputRoot = environment.HUIZUO_PRODUCT_INPUT!
    const template = join(inputRoot, 'resources/profile-templates/profile-cordis.yml')
    const original = readFileSync(template)
    writeFileSync(template, original.toString('utf8') + '\n# tampered\n')
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('profile template bytes or mode changed')
    writeFileSync(template, original)
    unlinkSync(template)
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('profile template set changed')
    writeFileSync(template, original)
  })

  it('rejects helper plist tampering and native source-pin changes', () => {
    const root = fixtureRoot()
    const inputRoot = assemble(root).environment.HUIZUO_PRODUCT_INPUT!
    const plist = join(inputRoot, 'helpers/BaishangMembershipStore.app/Contents/Info.plist')
    const originalPlist = readFileSync(plist, 'utf8')
    writeFileSync(plist, originalPlist.replace('ai.baishang.desktop.membership-store', 'changed.bundle'))
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('nativeHelperPlist changed after assembly')
    writeFileSync(plist, originalPlist)
    const profile = join(inputRoot, 'helpers/BaishangMembershipStore.app/Contents/embedded.provisionprofile')
    writeFileSync(profile, 'tampered profile')
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('nativeHelperProvisioningProfile changed after assembly')

    const pinned = fixtureRoot()
    const config = JSON.parse(readFileSync(join(REPOSITORY, 'apps/desktop/config/huizuo-product.json'), 'utf8')) as { nativeHelper: { compilerInputs: Record<string, string> } }
    config.nativeHelper.compilerInputs['resources/native-membership/MembershipStore.swift'] = '0'.repeat(64)
    const configPath = join(pinned, 'native-pin-change.json')
    writeFileSync(configPath, JSON.stringify(config))
    expect(() => assemble(pinned, undefined, configPath)).toThrow('compiler receipt source pin differs')
  })

  it('rejects product icon tampering and incorrect approved pins', () => {
    const root = fixtureRoot()
    const inputRoot = assemble(root).environment.HUIZUO_PRODUCT_INPUT!
    writeFileSync(join(inputRoot, 'resources/icon.icns'), 'not the approved product icon')
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('productIconIcns changed after assembly')

    const changed = fixtureRoot()
    const config = JSON.parse(readFileSync(join(REPOSITORY, 'apps/desktop/config/huizuo-product.json'), 'utf8')) as { icons: { icnsSha256: string } }
    config.icons.icnsSha256 = '0'.repeat(64)
    const configPath = join(changed, 'wrong-icon-pin.json')
    writeFileSync(configPath, JSON.stringify(config))
    expect(() => assemble(changed, undefined, configPath)).toThrow('product config is invalid')
  })

  it('rejects release-info tampering without replacing the last valid assembly', () => {
    const root = fixtureRoot()
    const { environment } = assemble(root)
    const inputRoot = environment.HUIZUO_PRODUCT_INPUT!
    const releasePath = join(inputRoot, 'resources/release-info.json')
    const original = readFileSync(releasePath)
    writeFileSync(releasePath, JSON.stringify({ ...JSON.parse(original.toString('utf8')) as Record<string, unknown>, buildId: 'different-build' }), { mode: 0o600 })
    expect(() => readHuizuoProductInput(inputRoot)).toThrow('releaseInfo changed after assembly')
    writeFileSync(releasePath, original, { mode: 0o600 })
    expect(() => assemble(root)).not.toThrow()
    expect(statSync(inputRoot).isDirectory()).toBe(true)
  })
})


describe('Huizuo Web distribution inputs', () => {
  it('rejects an assembly without the actual Web distribution', () => {
    const root = fixtureRoot()
    assemble(root)
    rmSync(join(root, 'apps/web/dist'), { recursive: true, force: true })
    expect(() => assemble(root)).toThrow()
  })
})
