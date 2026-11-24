import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { valid } from 'semver'
import { desktopAboutMessages, readDesktopProductRelease } from '../src/product-release.ts'
import { en } from '../src/locale.ts'
import { createElectronBuilderConfig } from '../scripts/electron-builder-config.mjs'

const productConfig = JSON.parse(readFileSync(new URL('../config/huizuo-product.json', import.meta.url), 'utf8')) as { employeeVersion: string; buildNumber: string }
const roots: string[] = []
afterEach(() => { while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true }) })

describe('Desktop product display and updater identities', () => {
  it('keeps display fields separate from the package and updater SemVer', () => {
    const root = mkdtempSync(join(process.cwd(), '.product-release-test-'))
    roots.push(root)
    const release = {
      appId: 'ai.baishang.desktop', productName: '汇作AI', employee_version: productConfig.employeeVersion, buildNumber: productConfig.buildNumber,
    }
    writeFileSync(join(root, 'release-info.json'), JSON.stringify(release))
    expect(readDesktopProductRelease(root)).toEqual({ productName: '汇作AI', displayVersion: productConfig.employeeVersion, buildNumber: productConfig.buildNumber })
    expect(desktopAboutMessages(en, readDesktopProductRelease(root))).toMatchObject({ aboutMenu: 'About 汇作AI', aboutProduct: '汇作AI' })
    const builder = createElectronBuilderConfig({ DSH_DESKTOP_APP_ID: 'com.deepseek.harness', DSH_DESKTOP_UNSIGNED: '1' }, 'darwin', 'arm64')
    expect(builder.electronFuses).toEqual({ runAsNode: true })
    expect(builder.mac.minimumSystemVersion).toBeUndefined()
    expect(builder.mac.identity).toBe('-')
    expect(valid(builder.extraMetadata.version ?? '0.2.2-rc.1')).toBe('0.2.2-rc.1')
    expect(valid(productConfig.employeeVersion)).toBeNull()
  })

  it.each([
    ['0.2.2.1.104', '104'],
    ['0.2.2.1.105', '105'],
    ['0.2.2.1.106', '106'],
  ])('reads product display version %s with matching build %s', (displayVersion, buildNumber) => {
    const root = mkdtempSync(join(process.cwd(), '.product-release-test-'))
    roots.push(root)
    writeFileSync(join(root, 'release-info.json'), JSON.stringify({
      appId: 'ai.baishang.desktop', productName: '汇作AI', employee_version: displayVersion, buildNumber,
    }))
    expect(readDesktopProductRelease(root)).toEqual({ productName: '汇作AI', displayVersion, buildNumber })
  })

  it.each([
    { name: 'a mismatched build number', fields: { employee_version: '0.2.2.1.104', buildNumber: '103' } },
    { name: 'a version without five numeric parts', fields: { employee_version: '0.2.2.105' } },
    { name: 'a different application ID', fields: { appId: 'com.deepseek.harness' } },
    { name: 'a different product name', fields: { productName: 'Huizuo Harness' } },
  ])('rejects $name', ({ fields }) => {
    const root = mkdtempSync(join(process.cwd(), '.product-release-test-'))
    roots.push(root)
    writeFileSync(join(root, 'release-info.json'), JSON.stringify({
      appId: 'ai.baishang.desktop', productName: '汇作AI',
      employee_version: productConfig.employeeVersion, buildNumber: productConfig.buildNumber, ...fields,
    }))
    expect(() => readDesktopProductRelease(root)).toThrow('desktop product: invalid release-info display identity')
  })

  it('retains upstream About metadata when no product release-info exists', () => {
    const root = mkdtempSync(join(process.cwd(), '.product-release-test-'))
    roots.push(root)
    expect(readDesktopProductRelease(root)).toBeUndefined()
    expect(desktopAboutMessages(en, undefined)).toMatchObject({ aboutMenu: 'About Huizuo Harness', aboutProduct: 'Huizuo Harness' })
  })
})
