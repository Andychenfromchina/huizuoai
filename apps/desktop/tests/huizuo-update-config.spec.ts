import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveHuizuoUpdateMode } from '../scripts/huizuo-update-config.mjs'
import { validateDesktopPackageEnvironment } from '../scripts/desktop-package-environment.mjs'

const MACOS = { platform: 'darwin', arch: 'arm64' } as const

async function withDirectory(action: (directory: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'huizuo-update-config-'))
  try { await action(directory) } finally { await rm(directory, { recursive: true, force: true }) }
}

describe('Huizuo product update configuration', () => {
  it('retains environment-owned behavior for non-Huizuo packages and explicit environment mode', async () => {
    expect(resolveHuizuoUpdateMode({})).toBe('environment')
    await withDirectory(async (directory) => {
      const path = join(directory, 'product.json')
      await writeFile(path, '{}')
      expect(resolveHuizuoUpdateMode({ HUIZUO_PRODUCT_CONFIG: path })).toBe('environment')
      await writeFile(path, JSON.stringify({ updates: { mode: 'environment' } }))
      expect(resolveHuizuoUpdateMode({ HUIZUO_PRODUCT_CONFIG: path })).toBe('environment')
      await writeFile(path, JSON.stringify({ updates: { mode: 'unconfigured' } }))
      expect(resolveHuizuoUpdateMode({ HUIZUO_PRODUCT_CONFIG: path })).toBe('unconfigured')
    })
  })

  it.each([{ mode: 'upstream' }, { mode: 'test' }, {}, { mode: 'unconfigured', origin: 'https://updates.example.com' }])('rejects an implicit or mixed update configuration %j', async (updates) => {
    await withDirectory(async (directory) => {
      const path = join(directory, 'product.json')
      await writeFile(path, JSON.stringify({ updates }))
      expect(() => resolveHuizuoUpdateMode({ HUIZUO_PRODUCT_CONFIG: path })).toThrow(/updates\.mode/u)
    })
  })

  it('requires no feed or policy in unconfigured mode while preserving signing and the directory-only route', async () => {
    await withDirectory(async (directory) => {
      const product = join(directory, 'product.json')
      const keychain = join(directory, 'login.keychain-db')
      await writeFile(product, JSON.stringify({ updates: { mode: 'unconfigured' } }))
      await writeFile(keychain, 'public-keychain-fixture')
      const environment = {
        DSH_DESKTOP_APP_ID: 'ai.baishang.desktop',
        DSH_DESKTOP_MACOS_SIGNING_IDENTITY: 'yongjun chen (2U769JZG33)', DSH_DESKTOP_MACOS_TEAM_ID: '2U769JZG33',
        DSH_DESKTOP_MACOS_USE_EXISTING_KEYCHAIN: '1', DSH_DESKTOP_MACOS_EXISTING_KEYCHAIN: keychain,
        DSH_DESKTOP_MACOS_CERTIFICATE_SHA1: '4B73C106B6E98E47E8EA2DA383BE8D0F7ADC9D18',
        APPLE_KEYCHAIN_PROFILE: 'huizuo-notary', HUIZUO_PRODUCT_CONFIG: product,
        DSH_DESKTOP_MANDATORY_UPDATE_TEST_ORIGIN: 'https://policy.example.com',
        DSH_DESKTOP_MANDATORY_UPDATE_CONFIG: JSON.stringify({ allowedAuthOrigins: ['https://policy.example.com'] }),
      }
      expect(() => { validateDesktopPackageEnvironment(environment, MACOS, { directory: true }) }).not.toThrow()
      expect(() => { validateDesktopPackageEnvironment(environment, MACOS) }).toThrow(/signed --dir App route/u)
      await writeFile(product, JSON.stringify({ updates: { mode: 'environment' } }))
      expect(() => { validateDesktopPackageEnvironment(environment, MACOS, { directory: true }) }).toThrow(/DOWNLOAD_TEST_ORIGIN/u)
    })
  })
})
