import { describe, expect, it } from 'vitest'
import { desktopCliSupportDirectory } from '../src/cli.ts'

describe('Desktop CLI runtime support paths', () => {
  it('resolves product, ASAR, and ordinary repository layouts without aliases', () => {
    expect(desktopCliSupportDirectory('/opt/product/Resources/baishang-entry/core')).toBe('/opt/product/Resources/runtime')
    expect(desktopCliSupportDirectory('/opt/product/Resources/app.asar/dsh')).toBe('/opt/product/Resources/runtime')
    expect(desktopCliSupportDirectory('/opt/repository')).toBe('/opt/runtime')
  })
})
