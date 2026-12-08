import { put, makePublishingConsumer, makeRuntime } from './helpers/huizuo-adapter-runtime.ts'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { Arch, Packager } from 'app-builder-lib'
import { MacPackager } from 'app-builder-lib/out/macPackager.js'
import { MacTargetHelper } from 'app-builder-lib/out/mac/MacTargetHelper.js'
import { join, relative, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { prepareHuizuoProductInputs, readHuizuoProductConfig } from '../scripts/huizuo-product-adapter.ts'
import { signHuizuoNestedHelper, verifyHuizuoNestedHelper, type HuizuoHelperSignatureOperations } from '../src/huizuo-signed-helper.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'
import { assertMacOSRuntimeSignatureDetails } from '../scripts/verify-macos-signature.mjs'

const afterPackSign = vi.hoisted(() => vi.fn())
vi.mock('/apps/desktop/lib/types/huizuo-signed-helper.js', () => ({ signHuizuoNestedHelper: afterPackSign }))

const REPOSITORY = resolve(import.meta.dirname, '../../..')
const EXPECTED = { signingIdentity: 'Example Signing', teamId: '2U769JZG33' } as const
const MOCK_NON_SIGNATURE_DIGEST = '1c5e9f08d7f27a403078010b1802e1153b04950ab5c1386666029ab1c41ab6ed'
const roots: string[] = []
let root: string
let audit: ReturnType<typeof prepareHuizuoProductInputs>['audit']
let helperApp: string
let receiptPath: string

function copy(source: string, destination: string): void {
  mkdirSync(join(destination, '..'), { recursive: true })
  cpSync(source, destination, { recursive: true, verbatimSymlinks: true })
}

function makeSources(): void {
  makePublishingConsumer(root)
  put(join(root, 'packages/harness-membership/dist/index.js'), 'export const harnessMembership = true\n')
  put(join(root, 'packages/dsh-horizon-membership-rc2/dist/index.js'), 'export const horizonMembership = true\n')
  put(join(root, 'package.json'), JSON.stringify({ name: 'fixture', version: '0.2.2-rc.1' }))
  put(join(root, 'app/electron-membership-startup.mjs'), 'export {}\n')
  copy(join(REPOSITORY, 'app/agent-host/lib/profile-paths.mjs'), join(root, 'app/agent-host/lib/profile-paths.mjs'))
  copy(join(REPOSITORY, 'app/input/config/contracts'), join(root, 'app/input/config/contracts'))
  copy(join(REPOSITORY, 'app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json'), join(root, 'app/input/preset/skills/ark-seedance-video-generation/references/official-doc-index.json'))
  put(join(root, 'app/input/preset/skills/example/SKILL.md'), '---\nname: example\ndescription: Fixture\n---\n# Example\n')
  put(join(root, 'packages/harness-membership/package.json'), JSON.stringify({ name: '@horizon/harness-membership', version: '0.11.28' }))
  put(join(root, 'packages/dsh-horizon-membership-rc2/package.json'), JSON.stringify({ name: '@baishang-ai/dsh-horizon-membership-rc2', version: '0.1.1' }))
  for (const name of ['dsh-character-settings', 'dsh-local-materials-settings', 'dsh-media-runtime-darwin-arm64', 'dsh-ui-copy']) {
    put(join(root, 'app/input/packages', name, 'package.json'), JSON.stringify({ name: `@baishang-ai/${name}`, version: '0.1.0' }))
  }
  put(join(root, 'packages/browser-use/browser-use/package.json'), JSON.stringify({ name: '@deepseek-ai/dsh-browser-use', version: '0.2.2-rc.1' }))
  put(join(root, 'apps/desktop-host/lib/index.js'), 'export {}\n')
  put(join(root, 'apps/web/dist/index.html'), '<!doctype html><title>Fixture</title>\n')
  put(join(root, 'apps/desktop/config/huizuo-product.json'), '{}\n')
  put(join(root, 'apps/desktop/src/huizuo-product-adapter.ts'), 'export {}\n')
  copy(join(REPOSITORY, 'apps/desktop/resources/profile-templates'), join(root, 'apps/desktop/resources/profile-templates'))
  put(join(root, 'vendor/cordis/package.json'), JSON.stringify({ name: '@deepseek-ai/cordis', version: '4.0.4' }))
}

function manifest(): string {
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
  const path = join(root, 'source.tsv')
  writeFileSync(path, rows.sort().join('\n') + '\n')
  return path
}

function operations(details?: string): HuizuoHelperSignatureOperations {
  return {
    signBundle: vi.fn<HuizuoHelperSignatureOperations['signBundle']>(async (app) => {
      appendFileSync(join(app, 'Contents/MacOS/BaishangMembershipStore'), 'SIGNATURE_ONLY')
      mkdirSync(join(app, 'Contents/_CodeSignature'), { recursive: true })
      writeFileSync(join(app, 'Contents/_CodeSignature/CodeResources'), 'boundary-only signature fixture\n')
    }),
    verifyBundle: vi.fn(),
    verifyRuntime: vi.fn(),
    assertDetails: assertMacOSRuntimeSignatureDetails,
    inspect: () => ({
      details: details ?? `Authority=Developer ID Application: ${EXPECTED.signingIdentity}\nTeamIdentifier=${EXPECTED.teamId}\nTimestamp=2026-11-10T00:00:00Z\nCodeDirectory v=20500 flags=0x10000(runtime)\nIdentifier=ai.baishang.desktop.membership-store\n`,
      entitlements: JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', audit.environment.helperEntitlements], { encoding: 'utf8' })),
      architecture: 'arm64',
    }),
    nonSignatureDigest: async () => MOCK_NON_SIGNATURE_DIGEST,
    selfCheck: () => ({ exitCode: 0, signal: null }),
  }
}

beforeEach(() => {
  root = mkdtempSync(join(REPOSITORY, '.huizuo-signed-test-'))
  roots.push(root)
  makeSources()
  const result = prepareHuizuoProductInputs({ target: { platform: 'darwin', arch: 'arm64' }, runtimeRoot: makeRuntime(root),
    outputRoot: join(root, 'apps/desktop/.desktop-build/targets/mac-arm64/product-input'), sourceManifestPath: manifest(),
    sourceRoot: root, appRoot: join(root, 'app'), packagesRoot: join(root, 'packages'), appsRoot: join(root, 'apps'),
    vendorRoot: join(root, 'vendor'), templatesRoot: join(root, 'apps/desktop/resources/profile-templates') })
  audit = result.audit
  helperApp = join(root, 'signed-app/Contents/Helpers/BaishangMembershipStore.app')
  cpSync(audit.environment.helperApp, helperApp, { recursive: true, verbatimSymlinks: true })
  receiptPath = join(root, 'signed-helper.json')
  afterPackSign.mockReset()
})

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true })
  vi.clearAllMocks()
})

describe('Signed Huizuo packaging seams', () => {
  it('accepts changed signature bytes with a verified receipt and current signature checks', async () => {
    const receipt = await signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() })
    const compilerPin = readHuizuoProductConfig(join(REPOSITORY, 'apps/desktop/config/huizuo-product.json')).nativeHelper.executableSha256
    const compilerPath = join(audit.environment.helperApp, 'Contents/MacOS/BaishangMembershipStore')
    expect(createHash('sha256').update(readFileSync(compilerPath)).digest('hex')).toBe(compilerPin)
    expect(receipt.source.compilerExecutableSha256).toBe(compilerPin)
    expect(receipt.final.executableSha256).not.toBe(compilerPin)
    expect(receipt.source.nonSignatureDigest).toBe(MOCK_NON_SIGNATURE_DIGEST)
    expect(receipt.final.nonSignatureDigest).toBe(receipt.source.nonSignatureDigest)
    expect(existsSync(receiptPath)).toBe(true)
    await expect(
      verifyHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() }),
    ).resolves.toEqual(receipt)
  })

  it.each(['team', 'identifier', 'entitlements'] as const)('rejects an incorrect signed-helper %s', async (kind) => {
    let details = `Authority=Developer ID Application: ${EXPECTED.signingIdentity}\nTeamIdentifier=${EXPECTED.teamId}\nTimestamp=today\nCodeDirectory v=20500 flags=0x10000(runtime)\nIdentifier=ai.baishang.desktop.membership-store\n`
    if (kind === 'team') details = details.replace(EXPECTED.teamId, 'WRONGTEAM')
    if (kind === 'identifier') details = details.replace('ai.baishang.desktop.membership-store', 'wrong.identifier')
    const current = { ...operations(details) }
    if (kind === 'entitlements') current.inspect = () => ({ details, entitlements: {}, architecture: 'arm64' })
    await expect(signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: current })).rejects.toThrow()
    expect(existsSync(receiptPath)).toBe(false)
  })

  it('rejects a missing profile or a system-killed signed-role self-check without a receipt', async () => {
    const profile = join(helperApp, 'Contents/embedded.provisionprofile')
    const original = readFileSync(profile)
    rmSync(profile)
    await expect(signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() })).rejects.toThrow()
    expect(existsSync(receiptPath)).toBe(false)
    writeFileSync(profile, original)
    const current = { ...operations(), selfCheck: () => ({ exitCode: null, signal: 'SIGKILL' }) }
    await expect(signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: current })).rejects.toThrow('signed-role self-check failed')
    expect(existsSync(receiptPath)).toBe(false)
  })

  it('rejects non-signature payload drift without issuing a receipt', async () => {
    const current = { ...operations() }
    let digestCalls = 0
    current.nonSignatureDigest = vi.fn(async () => ++digestCalls === 1 ? MOCK_NON_SIGNATURE_DIGEST : 'different-code-digest')
    await expect(signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: current })).rejects.toThrow('non-signature code changed')
    expect(existsSync(receiptPath)).toBe(false)
  })

  it('rejects missing, stale, and wrong-helper receipts', async () => {
    await expect(
      verifyHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() }),
    ).rejects.toThrow()
    await signHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() })
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8')) as { final: { helperApp: string } }
    receipt.final.helperApp = join(root, 'different-helper.app')
    writeFileSync(receiptPath, JSON.stringify(receipt))
    await expect(verifyHuizuoNestedHelper({ audit, helperApp, receiptPath, expected: EXPECTED, operations: operations() })).rejects.toThrow('mismatched signed-helper receipt')
  })

  it('rejects a Build 91 packager environment for a newer sealed product input', () => {
    expect(() => createElectronBuilderConfig({ ...environmentFromAudit(), DSH_DESKTOP_UNSIGNED: '1',
      HUIZUO_DISPLAY_VERSION: '0.2.2.1.91', HUIZUO_BUILD_NUMBER: '91' })).toThrow('product display identity differs')
  })

  it('keeps unsigned afterPack on original bytes with no signer and no baishang-entry signIgnore', async () => {
    const builder = createElectronBuilderConfig({ ...environmentFromAudit(), DSH_DESKTOP_UNSIGNED: '1' })
    expect(builder.mac.signIgnore).not.toContain('/Contents/Resources/baishang-entry(?:/|$)')
    copyProductIcons()
    cpSync(audit.environment.entryRoot, join(root, 'app-output/resources/baishang-entry'), { recursive: true, verbatimSymlinks: true })
    await builder.afterPack({ appOutDir: join(root, 'app-output'), packager: { getResourcesDir: () => join(root, 'app-output/resources') } } as never)
    expect(afterPackSign).not.toHaveBeenCalled()
  })

  it('uses actual osx-sign ignore and afterPack ordering with the final helper and sealed runtime', async () => {
    const builder = createElectronBuilderConfig({ ...environmentFromAudit(), DSH_DESKTOP_UNSIGNED: '0' })
    expect(builder.mac.signIgnore).toContain('/Contents/Resources/baishang-entry(?:/|$)')
    const info = new Packager({ projectDir: root })
    Object.defineProperties(info, {
      config: { value: {} }, metadata: { value: { name: 'fixture', version: '1.0.0' } },
      buildResourcesDir: { value: root },
    })
    const helper = new MacTargetHelper(new MacPackager(info))
    const options = await helper.buildSignOptions('/Contents', { hash: 'identity-hash', name: EXPECTED.signingIdentity }, 'distribution', false,
      { signIgnore: [...builder.mac.signIgnore] }, undefined, Arch.arm64)
    if (typeof options.ignore !== 'function') throw new Error('Missing signing ignore predicate')
    expect(options.ignore('/Contents/Resources/baishang-entry/core/native/addon.node')).toBe(true)
    expect(options.ignore('/Contents/Resources/other-file')).toBe(false)
    expect(options.ignore('/Contents/Helpers/BaishangMembershipStore.app/Contents/MacOS/BaishangMembershipStore')).toBe(true)

    const entryRoot = join(root, 'app-output/resources/baishang-entry')
    copyProductIcons()
    cpSync(audit.environment.entryRoot, entryRoot, { recursive: true, verbatimSymlinks: true })
    const before = createHash('sha256').update(readFileSync(join(entryRoot, 'desktop-runtime.json'))).digest('hex')
    const receiptEnv = join(root, 'packaging-run/huizuo-signed-helper.json')
    const environment: NodeJS.ProcessEnv = { ...environmentFromAudit(), DSH_DESKTOP_UNSIGNED: '0', DSH_DESKTOP_PACKAGING_RUN_DIR: join(root, 'packaging-run') }
    const signedBuilder = createElectronBuilderConfig(environment)
    await signedBuilder.afterPack({ appOutDir: join(root, 'app-output'), packager: {
      getResourcesDir: () => join(root, 'app-output/resources'), config: { publish: signedBuilder.publish }, appInfo: { updaterCacheDirName: 'ai.baishang.desktop' },
    } } as never)
    expect(afterPackSign).toHaveBeenCalledOnce()
    expect(afterPackSign.mock.calls[0]![0]).toMatchObject({
      helperApp: join(root, 'app-output/Helpers/BaishangMembershipStore.app'), receiptPath: receiptEnv, expected: EXPECTED,
    })
    expect(environment.HUIZUO_SIGNED_HELPER_RECEIPT).toBe(receiptEnv)
    expect(createHash('sha256').update(readFileSync(join(entryRoot, 'desktop-runtime.json'))).digest('hex')).toBe(before)
  })
})

function copyProductIcons(): void {
  copy(audit.environment.iconPng, join(root, 'app-output/resources/icon.png'))
  copy(audit.environment.iconIcns, join(root, 'app-output/resources/icon.icns'))
}

function environmentFromAudit() {
  return {
    HUIZUO_PRODUCT_INPUT: audit.environment.inputRoot,
    HUIZUO_PRODUCT_NAME: audit.environment.productName,
    HUIZUO_ARTIFACT_STEM: audit.environment.artifactStem,
    HUIZUO_DISPLAY_VERSION: audit.environment.displayVersion,
    HUIZUO_BUILD_NUMBER: audit.environment.buildNumber,
    DSH_DESKTOP_APP_ID: 'ai.baishang.desktop', DSH_DESKTOP_TARGET_PLATFORM: 'darwin', DSH_DESKTOP_TARGET_ARCH: 'arm64',
    DSH_DESKTOP_AUTO_UPDATE_ENV: 'test', DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com', DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef',
    DSH_DESKTOP_MACOS_SIGNING_IDENTITY: EXPECTED.signingIdentity, DSH_DESKTOP_MACOS_TEAM_ID: EXPECTED.teamId,
    APPLE_KEYCHAIN_PROFILE: 'fixture', DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
    DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://login.example.com'] }),
  }
}


describe('Huizuo update isolation', () => {
  it('omits upstream feed and mandatory policy metadata for an unconfigured product', async () => {
    const productConfig = join(root, 'apps/desktop/config/huizuo-product.json')
    const config = readHuizuoProductConfig(join(REPOSITORY, 'apps/desktop/config/huizuo-product.json'))
    writeFileSync(productConfig, JSON.stringify({ ...config, updates: { mode: 'unconfigured' } }))
    const result = prepareHuizuoProductInputs({ target: { platform: 'darwin', arch: 'arm64' }, runtimeRoot: makeRuntime(root),
      outputRoot: join(root, 'apps/desktop/.desktop-build/targets/mac-arm64/product-input-unconfigured'), sourceManifestPath: manifest(),
      sourceRoot: root, appRoot: join(root, 'app'), packagesRoot: join(root, 'packages'), appsRoot: join(root, 'apps'),
      vendorRoot: join(root, 'vendor'), templatesRoot: join(root, 'apps/desktop/resources/profile-templates'), configPath: productConfig })
    audit = result.audit
    const environment = { ...environmentFromAudit(), HUIZUO_PRODUCT_CONFIG: productConfig,
      DSH_DESKTOP_PACKAGING_RUN_DIR: join(root, 'packaging-run') }
    const builder = createElectronBuilderConfig(environment)
    expect(builder.publish).toBeNull()
    expect(builder.extraMetadata.huizuoUpdateMode).toBe('unconfigured')
    expect(builder.extraMetadata).not.toHaveProperty('dshMandatoryUpdatePolicy')
    copyProductIcons()
    cpSync(audit.environment.entryRoot, join(root, 'app-output/resources/baishang-entry'), { recursive: true, verbatimSymlinks: true })
    await builder.afterPack({ appOutDir: join(root, 'app-output'), packager: {
      getResourcesDir: () => join(root, 'app-output/resources'), config: { publish: builder.publish }, appInfo: { updaterCacheDirName: 'ai.baishang.desktop' },
    } } as never)
    expect(existsSync(join(root, 'app-output/resources/app-update.yml'))).toBe(false)
    expect(afterPackSign).toHaveBeenCalledOnce()
  })
})
