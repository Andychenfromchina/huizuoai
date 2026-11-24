import { describe, expect, it } from 'vitest'
import { desktopLocalPackageEnvironment } from '../scripts/package-target.ts'

describe('Desktop local product environment', () => {
  it('preserves the upstream default only outside the product adapter', () => {
    expect(desktopLocalPackageEnvironment({}).DSH_DESKTOP_APP_ID).toBe('com.deepseek.harness')
  })

  it('retains the selected product appId while stripping signing inputs', () => {
    const environment = desktopLocalPackageEnvironment({
      HUIZUO_PRODUCT_CONFIG: '/fixture/product.json', DSH_DESKTOP_APP_ID: 'ai.baishang.desktop', CSC_LINK: 'secret.p12',
    })
    expect(environment.DSH_DESKTOP_APP_ID).toBe('ai.baishang.desktop')
    expect(environment.CSC_LINK).toBeUndefined()
  })
})
