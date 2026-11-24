import { expect, it } from 'vitest'
import { desktopUpdateChannel } from '../src/update-channel.ts'

it('reads the installed channel independently from the current version', () => {
  expect(desktopUpdateChannel({ version: '1.0.0', dshDesktopUpdateChannel: 'nightly' })).toBe('nightly')
  expect(desktopUpdateChannel({ version: '1.0.0', dshDesktopUpdateChannel: 'latest' })).toBe('latest')
  expect(desktopUpdateChannel({ version: '1.0.0' })).toBe('nightly')
  expect(() => desktopUpdateChannel({ dshDesktopUpdateChannel: 'beta' })).toThrow(/channel/u)
  expect(() => desktopUpdateChannel(null)).toThrow(/manifest/u)
})


import { desktopProductUpdateMode } from '../src/update-channel.ts'

it('reads only the explicitly sealed product update mode', () => {
  expect(desktopProductUpdateMode({ version: '1.0.0' })).toBe('environment')
  expect(desktopProductUpdateMode({ huizuoUpdateMode: 'environment' })).toBe('environment')
  expect(desktopProductUpdateMode({ huizuoUpdateMode: 'unconfigured' })).toBe('unconfigured')
  expect(() => desktopProductUpdateMode({ huizuoUpdateMode: 'test' })).toThrow(/product update mode/u)
  expect(() => desktopProductUpdateMode(null)).toThrow(/manifest/u)
})
