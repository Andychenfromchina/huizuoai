import { resolve } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { packageTarget, parseDesktopPackageInvocation } from '../scripts/package-target.ts'
import { prepareHuizuoProductInputs, verifyHuizuoProductInput } from '../scripts/huizuo-product-adapter.ts'
import { notarizeMacOS } from '../scripts/notarize-macos.mjs'

vi.mock('../scripts/huizuo-product-adapter.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../scripts/huizuo-product-adapter.ts')>(),
  prepareHuizuoProductInputs: vi.fn(() => ({ environment: {
    HUIZUO_PRODUCT_INPUT: '/fixture/product-input', HUIZUO_PRODUCT_NAME: '汇作AI', HUIZUO_ARTIFACT_STEM: 'huizuo',
    HUIZUO_DISPLAY_VERSION: '0.2.2.1.91', HUIZUO_BUILD_NUMBER: '91',
  }, audit: {} })),
  verifyHuizuoProductInput: vi.fn(async () => ({})),
}))
vi.mock('../scripts/macos-notarization-proxy.ts', () => ({ withMacOSNotarizationProxy: vi.fn(<T>(_proxy: string | undefined, action: () => Promise<T>) => action()) }))
vi.mock('../scripts/notarize-macos.mjs', () => ({ notarizeMacOS: vi.fn(async () => {}) }))
vi.mock('../scripts/package-macos.ts', () => ({ packageMacOSArtifacts: vi.fn(async () => {}) }))
vi.mock('node:fs', async importOriginal => ({ ...await importOriginal<typeof import('node:fs')>(),
  rmSync: vi.fn(), mkdirSync: vi.fn(), writeFileSync: vi.fn(), renameSync: vi.fn() }))
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks() })

function supervisor() {
  vi.stubEnv('npm_execpath', 'fixture-pnpm.cjs')
  const stages: string[] = []
  const run = { directory: 'fixture-record', finish: vi.fn(),
    run: vi.fn(async (stage: string, _executable: string, _args: readonly string[], _options: { env: NodeJS.ProcessEnv }) => {
      stages.push(stage)
      if (stage.startsWith('exec electron-builder')) _options.env.HUIZUO_SIGNED_HELPER_RECEIPT = '/fixture/receipt.json'
    }) }
  return { run, stages }
}

const productEnvironment = {
  DSH_DESKTOP_APP_ID: 'ai.baishang.desktop', DSH_DESKTOP_AUTO_UPDATE_ENV: 'test',
  DOWNLOAD_TEST_ORIGIN: 'https://updates.example.com', DOWNLOAD_TEST_RELEASE_ID: '0123456789abcdef0123456789abcdef',
  HUIZUO_PRODUCT_CONFIG: resolve('apps/desktop/config/huizuo-product.json'), HUIZUO_SOURCE_MANIFEST: '/fixture/source.tsv',
  HUIZUO_BUILD_ARTIFACT_MANIFEST: '/fixture/build-artifacts.json',
}

it('prepares and verifies product inputs with the deterministic full build and no builder or signing stage', async () => {
  const { run, stages } = supervisor()
  await packageTarget(parseDesktopPackageInvocation(['mac-arm64', '--prepare-only'], 'darwin', 'arm64'), {
    ...productEnvironment, HUIZUO_PRE_SIGNING_PREPARE: '1',
  }, run)
  expect(stages[0]).toBe('run build:official --serial')
  expect(run.run.mock.calls.find(call => call[0] === 'run prepare:dsh')![3].env.DSH_DESKTOP_UNSIGNED).toBe('1')
  expect(prepareHuizuoProductInputs).toHaveBeenCalledOnce()
  expect(vi.mocked(prepareHuizuoProductInputs).mock.calls[0]![0]).toMatchObject({
    sourceManifestPath: '/fixture/source.tsv', buildArtifactManifestPath: '/fixture/build-artifacts.json',
  })
  expect(verifyHuizuoProductInput).toHaveBeenCalledWith('/fixture/product-input', { platform: 'darwin', arch: 'arm64' })
  expect(stages.at(-1)).toBe('run prepare:dsh')
  expect(stages.some(stage => stage.includes('electron-builder') || stage.includes('sign:primary-runtime'))).toBe(false)
})

it.each([
  { flags: ['--dir'] }, { flags: ['--skip-notarization'] }, { flags: ['--skip-notarization', '--dir'] },
] as const)('uses the bound product App for signed $flags', async ({ flags }) => {
  const { run } = supervisor()
  await packageTarget(parseDesktopPackageInvocation(['mac-arm64', ...flags], 'darwin', 'arm64'), {
    ...productEnvironment, APPLE_KEYCHAIN_PROFILE: 'fixture', CSC_LINK: 'fixture.p12', CSC_KEY_PASSWORD: '',
  }, run)
  const modes: readonly string[] = flags
  const calls = run.run.mock.calls
  const builders = calls.filter(call => call[0].includes('electron-builder'))
  expect(builders.length).toBeGreaterThan(0)
  for (const call of builders) expect(call[3].env.HUIZUO_PRODUCT_NAME).toBe('汇作AI')
  if (flags.length === 1 && flags[0] === '--dir') expect(vi.mocked(notarizeMacOS).mock.calls[0]![0].appPath).toContain('/汇作AI.app')
  if (modes.includes('--skip-notarization') && !modes.includes('--dir')) {
    const artifacts = calls.filter(call => call[0].includes('--prepackaged'))
    expect(artifacts).toHaveLength(2)
    for (const call of artifacts) expect(call[0]).toContain(`${resolve('apps/desktop/.desktop-build/targets/mac-arm64/unnotarized-artifacts/mac-arm64')}/汇作AI.app`)
  }
  const smoke = calls.at(-1)!
  expect(smoke[0]).toContain('smoke-packaged-runtime.ts')
  expect(smoke[3].env.HUIZUO_SIGNED_HELPER_RECEIPT).toBe('/fixture/receipt.json')
})
