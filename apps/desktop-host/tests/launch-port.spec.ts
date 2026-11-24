import { describe, expect, it } from 'vitest'
import { desktopHostPort } from '../src/launch-port.ts'

describe('desktopHostPort', () => {
  it('keeps the production port when no override is configured', () => {
    expect(desktopHostPort({})).toBe('19387')
  })

  it('accepts an explicit isolated-launch port', () => {
    expect(desktopHostPort({ DSH_DESKTOP_HOST_PORT: '20443' })).toBe('20443')
    expect(desktopHostPort({ DSH_DESKTOP_HOST_PORT: '1' })).toBe('1')
    expect(desktopHostPort({ DSH_DESKTOP_HOST_PORT: '65535' })).toBe('65535')
  })

  it('normalizes leading zeros through the integer check', () => {
    expect(desktopHostPort({ DSH_DESKTOP_HOST_PORT: '08080' })).toBe('8080')
  })

  it.each(['', 'abc', '12x', '0', '65536', '-1', '1.5', ' 8080', '8080 '])('rejects %j as a port', (value) => {
    expect(() => desktopHostPort({ DSH_DESKTOP_HOST_PORT: value }))
      .toThrow('desktop host: DSH_DESKTOP_HOST_PORT must be an integer from 1 through 65535')
  })

  it('reads the given environment instead of the process environment', () => {
    const saved = process.env.DSH_DESKTOP_HOST_PORT
    process.env.DSH_DESKTOP_HOST_PORT = '1'
    try {
      expect(desktopHostPort({})).toBe('19387')
    } finally {
      if (saved === undefined) delete process.env.DSH_DESKTOP_HOST_PORT
      else process.env.DSH_DESKTOP_HOST_PORT = saved
    }
  })
})
