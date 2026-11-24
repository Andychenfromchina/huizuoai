import { describe, expect, it } from 'vitest'
import { createRootAcceptanceControl } from '../src/root-acceptance.ts'
import type { RootAcceptanceActivator, RootAcceptanceIntent, RootAcceptanceReceipt } from '../src/startup-contract.ts'

const intent = (): RootAcceptanceIntent => ({
  controlId: 'control-1',
  platformOrigin: 'https://platform.example.com',
  route: 'direct_key:messages',
  memberId: 'member-1',
  sessionId: 'session-1',
  releaseRef: { path: '/releases/v1.zip', bytes: 123, sha256: 'a'.repeat(64) },
})

const armedReceipt = (fixed: RootAcceptanceIntent): RootAcceptanceReceipt => ({
  controlId: fixed.controlId,
  platformOrigin: fixed.platformOrigin,
  memberId: fixed.memberId,
  sessionId: fixed.sessionId,
  releaseRef: fixed.releaseRef,
  state: 'armed',
})

const alwaysAvailable = () => true

function setup(activate?: RootAcceptanceActivator, available: () => boolean = alwaysAvailable) {
  const calls: RootAcceptanceIntent[] = []
  const activator: RootAcceptanceActivator = activate ?? (async (fixed) => {
    calls.push(fixed)
    return armedReceipt(fixed)
  })
  return { control: createRootAcceptanceControl(activator, available), calls }
}

const bind = (value: unknown) => ({ type: 'root-acceptance-bind', requestId: 1, intent: value })

describe('createRootAcceptanceControl', () => {
  it('binds a fixed intent, then arms exactly once through the activator', async () => {
    const { control, calls } = setup()
    const bound = await control(bind(intent()))
    expect(bound).toEqual({ state: 'bound' })
    const receipt = await control({ type: 'root-acceptance-trigger', requestId: 2 })
    expect(receipt.state).toBe('armed')
    expect(receipt).toMatchObject({ controlId: 'control-1', memberId: 'member-1', sessionId: 'session-1' })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ route: 'direct_key:messages' })
  })

  it('preserves an explicitly selected proxy Messages route', async () => {
    const { control, calls } = setup()
    await control(bind({ ...intent(), route: 'platform_proxy:messages' }))
    const receipt = await control({ type: 'root-acceptance-trigger', requestId: 2 })
    expect(receipt.state).toBe('armed')
    expect(calls[0]).toMatchObject({ route: 'platform_proxy:messages' })
  })

  it('freezes the bound intent handed to the activator and freezes the returned receipt', async () => {
    const { control, calls } = setup()
    await control(bind(intent()))
    const receipt = await control({ type: 'root-acceptance-trigger', requestId: 2 })
    expect(Object.isFrozen(calls[0])).toBe(true)
    expect(Object.isFrozen(calls[0]?.releaseRef)).toBe(true)
    expect(Object.isFrozen(receipt)).toBe(true)
  })

  it.each([
    ['missing key', () => { const v: Record<string, unknown> = { ...intent() }; delete v.memberId; return v }],
    ['extra key', () => ({ ...intent(), extra: true })],
    ['blank memberId', () => ({ ...intent(), memberId: '  ' })],
    ['empty controlId', () => ({ ...intent(), controlId: '' })],
    ['wrong route', () => ({ ...intent(), route: 'direct_key:other' })],
    ['non-string platformOrigin', () => ({ ...intent(), platformOrigin: 42 })],
    ['releaseRef extra key', () => ({ ...intent(), releaseRef: { ...intent().releaseRef, extra: 1 } })],
    ['relative release path', () => ({ ...intent(), releaseRef: { path: 'releases/v1.zip', bytes: 123, sha256: 'a'.repeat(64) } })],
    ['non-normalized release path', () => ({ ...intent(), releaseRef: { path: '/releases/../v1.zip', bytes: 123, sha256: 'a'.repeat(64) } })],
    ['NUL in release path', () => ({ ...intent(), releaseRef: { path: '/releases/v1\0.zip', bytes: 123, sha256: 'a'.repeat(64) } })],
    ['non-integer bytes', () => ({ ...intent(), releaseRef: { path: '/releases/v1.zip', bytes: 1.5, sha256: 'a'.repeat(64) } })],
    ['zero bytes', () => ({ ...intent(), releaseRef: { path: '/releases/v1.zip', bytes: 0, sha256: 'a'.repeat(64) } })],
    ['uppercase sha256', () => ({ ...intent(), releaseRef: { path: '/releases/v1.zip', bytes: 123, sha256: 'A'.repeat(64) } })],
    ['short sha256', () => ({ ...intent(), releaseRef: { path: '/releases/v1.zip', bytes: 123, sha256: 'abc' } })],
  ])('rejects a bind intent with %s', async (_label, make) => {
    const { control, calls } = setup()
    await expect(control(bind(make()))).rejects.toThrow('desktop ROOT: invalid fixed intent')
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['origin with path', 'https://platform.example.com/path'],
    ['origin with credentials', 'https://user:pass@platform.example.com'],
    ['non-http protocol', 'ftp://platform.example.com'],
  ])('rejects a bind intent whose platformOrigin is %s', async (_label, platformOrigin) => {
    const { control, calls } = setup()
    await expect(control(bind({ ...intent(), platformOrigin }))).rejects.toThrow('desktop ROOT: invalid fixed origin')
    expect(calls).toHaveLength(0)
  })

  it('propagates the URL parser error for an unparseable platformOrigin', async () => {
    const { control, calls } = setup()
    await expect(control(bind({ ...intent(), platformOrigin: 'platform.example.com' }))).rejects.toThrow('Invalid URL')
    expect(calls).toHaveLength(0)
  })

  it('rejects a second bind even after the first bind failed validation', async () => {
    const { control } = setup()
    await expect(control(bind({ ...intent(), memberId: '' }))).rejects.toThrow('desktop ROOT: invalid fixed intent')
    await expect(control(bind(intent()))).rejects.toThrow('desktop ROOT: binding unavailable')
  })

  it('rejects a bind when the activator is unavailable', async () => {
    const { control, calls } = setup(undefined, () => false)
    await expect(control(bind(intent()))).rejects.toThrow('desktop ROOT: binding unavailable')
    expect(calls).toHaveLength(0)
  })

  it('rejects a trigger before any bind, and a spent trigger also closes binding', async () => {
    const { control } = setup()
    await expect(control({ type: 'root-acceptance-trigger', requestId: 1 })).rejects.toThrow('desktop ROOT: trigger unavailable')
    await expect(control(bind(intent()))).rejects.toThrow('desktop ROOT: binding unavailable')
    await expect(control({ type: 'root-acceptance-trigger', requestId: 2 })).rejects.toThrow('desktop ROOT: trigger already spent')
  })

  it('rejects a second trigger after a successful activation', async () => {
    const { control } = setup()
    await control(bind(intent()))
    await control({ type: 'root-acceptance-trigger', requestId: 2 })
    await expect(control({ type: 'root-acceptance-trigger', requestId: 3 })).rejects.toThrow('desktop ROOT: trigger already spent')
  })

  it.each([
    ['extra key', { type: 'root-acceptance-trigger', requestId: 2, extra: true }],
    ['missing requestId', { type: 'root-acceptance-trigger' }],
    ['non-integer requestId', { type: 'root-acceptance-trigger', requestId: '2' }],
  ])('rejects a malformed trigger with %s', async (_label, message) => {
    const { control, calls } = setup()
    await control(bind(intent()))
    await expect(control(message)).rejects.toThrow('desktop ROOT: trigger unavailable')
    expect(calls).toHaveLength(0)
  })

  it.each([
    ['unknown type', { type: 'root-acceptance-unknown', requestId: 1 }],
    ['non-object message', 'root-acceptance-bind'],
    ['null message', null],
  ])('rejects %s as an invalid control', async (_label, message) => {
    const { control } = setup()
    await expect(control(message)).rejects.toThrow('desktop ROOT: invalid control')
  })

  it('rejects an activation receipt that does not echo the fixed intent', async () => {
    const activate: RootAcceptanceActivator = async (fixed) => ({ ...armedReceipt(fixed), memberId: 'member-2' })
    const { control } = setup(activate)
    await control(bind(intent()))
    await expect(control({ type: 'root-acceptance-trigger', requestId: 2 }))
      .rejects.toThrow('desktop ROOT: activation outcome unknown')
  })

  it('rejects activation when availability lapses while the activator resolves', async () => {
    let available = true
    const activate: RootAcceptanceActivator = async (fixed) => {
      available = false
      return armedReceipt(fixed)
    }
    const { control } = setup(activate, () => available)
    await control(bind(intent()))
    await expect(control({ type: 'root-acceptance-trigger', requestId: 2 }))
      .rejects.toThrow('desktop ROOT: activation outcome unknown')
  })

  it('rejects a trigger when availability lapses after binding', async () => {
    let available = true
    const { control, calls } = setup(undefined, () => available)
    await control(bind(intent()))
    available = false
    await expect(control({ type: 'root-acceptance-trigger', requestId: 2 }))
      .rejects.toThrow('desktop ROOT: trigger unavailable')
    expect(calls).toHaveLength(0)
  })

  it('propagates an activator failure and still spends the trigger', async () => {
    const activate: RootAcceptanceActivator = async () => { throw new Error('activation backend down') }
    const { control } = setup(activate)
    await control(bind(intent()))
    await expect(control({ type: 'root-acceptance-trigger', requestId: 2 })).rejects.toThrow('activation backend down')
    await expect(control({ type: 'root-acceptance-trigger', requestId: 3 })).rejects.toThrow('desktop ROOT: trigger already spent')
  })
})
