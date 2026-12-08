/** Private parent channel only; no renderer, profile, login or restart entry. */
import { isAbsolute, resolve } from 'node:path'
import type { RootAcceptanceActivator, RootAcceptanceIntent, RootAcceptanceReceipt } from './startup-contract.ts'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function fixedIntent(value: unknown): RootAcceptanceIntent {
  if (!exact(value, ['controlId', 'platformOrigin', 'route', 'memberId', 'sessionId', 'releaseRef'])
    || !['controlId', 'memberId', 'sessionId'].every(key => typeof value[key] === 'string' && value[key].trim().length > 0)
    || (value.route !== 'direct_key:messages' && value.route !== 'platform_proxy:messages') || typeof value.platformOrigin !== 'string'
    || !exact(value.releaseRef, ['path', 'bytes', 'sha256']) || typeof value.releaseRef.path !== 'string'
    || !isAbsolute(value.releaseRef.path) || resolve(value.releaseRef.path) !== value.releaseRef.path || value.releaseRef.path.includes('\0')
    || !Number.isSafeInteger(value.releaseRef.bytes) || (value.releaseRef.bytes as number) <= 0
    || typeof value.releaseRef.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.releaseRef.sha256)) {
    throw new Error('desktop ROOT: invalid fixed intent')
  }
  const origin = new URL(value.platformOrigin)
  if (origin.origin !== value.platformOrigin || origin.username !== '' || origin.password !== ''
    || !['http:', 'https:'].includes(origin.protocol)) throw new Error('desktop ROOT: invalid fixed origin')
  return Object.freeze({
    controlId: value.controlId as string, platformOrigin: value.platformOrigin,
    route: value.route === 'platform_proxy:messages' ? 'platform_proxy:messages' : 'direct_key:messages',
    memberId: value.memberId as string, sessionId: value.sessionId as string,
    releaseRef: Object.freeze({ path: value.releaseRef.path, bytes: value.releaseRef.bytes as number, sha256: value.releaseRef.sha256 }),
  })
}

/** One channel for this Host lifetime. Its trigger contains correlation metadata only. */
export function createRootAcceptanceControl(activate: RootAcceptanceActivator, available: () => boolean):
(message: unknown) => Promise<{ readonly state: 'bound' } | RootAcceptanceReceipt> {
  let bindingAttempted = false
  let triggerSpent = false
  let intent: RootAcceptanceIntent | undefined
  return async (message: unknown) => {
    if (typeof message !== 'object' || message === null || !('type' in message)) throw new Error('desktop ROOT: invalid control')
    const input = message as Record<string, unknown>
    if (input.type === 'root-acceptance-bind') {
      if (bindingAttempted || triggerSpent) throw new Error('desktop ROOT: binding unavailable')
      bindingAttempted = true
      if (!exact(input, ['type', 'requestId', 'intent']) || !Number.isSafeInteger(input.requestId)
        || !available()) throw new Error('desktop ROOT: binding unavailable')
      intent = fixedIntent(input.intent)
      return { state: 'bound' }
    }
    if (input.type !== 'root-acceptance-trigger') throw new Error('desktop ROOT: invalid control')
    if (triggerSpent) throw new Error('desktop ROOT: trigger already spent')
    triggerSpent = true
    if (!exact(input, ['type', 'requestId']) || !Number.isSafeInteger(input.requestId)
      || intent === undefined || !available()) throw new Error('desktop ROOT: trigger unavailable')
    const fixed = intent
    const receipt: unknown = await activate(fixed)
    if (!available() || !record(receipt) || receipt.state !== 'armed' || receipt.controlId !== fixed.controlId
      || receipt.platformOrigin !== fixed.platformOrigin || receipt.memberId !== fixed.memberId
      || receipt.sessionId !== fixed.sessionId || !record(receipt.releaseRef) || receipt.releaseRef.path !== fixed.releaseRef.path
      || receipt.releaseRef.bytes !== fixed.releaseRef.bytes || receipt.releaseRef.sha256 !== fixed.releaseRef.sha256) {
      throw new Error('desktop ROOT: activation outcome unknown')
    }
    return Object.freeze({ state: 'armed', controlId: fixed.controlId, platformOrigin: fixed.platformOrigin,
      memberId: fixed.memberId, sessionId: fixed.sessionId, releaseRef: fixed.releaseRef })
  }
}
