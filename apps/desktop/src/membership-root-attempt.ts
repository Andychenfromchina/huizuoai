/** Private ROOT delegation. A receipt records spent dispatch authority, never model success. */
import { open, readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'

export interface RootAcceptanceIntent {
  readonly controlId: string
  readonly platformOrigin: string
  readonly route: 'direct_key:messages' | 'platform_proxy:messages'
  readonly memberId: string
  readonly sessionId: string
  readonly releaseRef: { readonly path: string; readonly bytes: number; readonly sha256: string }
}

export type RootAcceptanceReceipt = Omit<RootAcceptanceIntent, 'route'> & { readonly state: 'armed' }

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export function trustedPath(value: unknown): value is string {
  return typeof value === 'string' && isAbsolute(value) && resolve(value) === value && !value.includes('\0')
}

/** Copy the trusted six fields before any await; callers cannot mutate the fixed dispatch. */
export function fixedRootAcceptanceIntent(value: unknown): RootAcceptanceIntent {
  if (!exact(value, ['controlId', 'platformOrigin', 'route', 'memberId', 'sessionId', 'releaseRef'])
    || !['controlId', 'memberId', 'sessionId'].every(key => typeof value[key] === 'string' && value[key].trim().length > 0)
    || (value.route !== 'direct_key:messages' && value.route !== 'platform_proxy:messages') || typeof value.platformOrigin !== 'string'
    || !exact(value.releaseRef, ['path', 'bytes', 'sha256']) || !trustedPath(value.releaseRef.path)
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

interface AttemptReceipt {
  readonly schemaVersion: 1
  readonly recordKind: 'root.g4.controlled_question.dispatch_attempt'
  readonly state: 'ATTEMPTED'
  readonly startedAt: string
  readonly intent: RootAcceptanceIntent
  readonly retryAllowed: false
}

/** The unexported identity cannot be recovered from JSON or from the diagnostic reader. */
declare const permitType: unique symbol
export interface RootDispatchPermit { readonly [permitType]: true }
const permits = new WeakSet<object>()
const attemptedPaths = new Set<string>()

/** Only an already-authorized parent composition supplies this path. Configuration performs no I/O. */
export function createRootDispatchAttempt(path: string, value: RootAcceptanceIntent): () => Promise<RootDispatchPermit> {
  if (!trustedPath(path)) throw new Error('desktop ROOT: invalid attempt path')
  const intent = fixedRootAcceptanceIntent(value)
  let attempted = false
  return async () => {
    if (attempted || attemptedPaths.has(path)) throw new Error('desktop ROOT: dispatch already attempted')
    attempted = true
    attemptedPaths.add(path)
    const receipt: AttemptReceipt = { schemaVersion: 1, recordKind: 'root.g4.controlled_question.dispatch_attempt',
      state: 'ATTEMPTED', startedAt: new Date().toISOString(), intent, retryAllowed: false }
    const body = Buffer.from(JSON.stringify(receipt) + '\n', 'utf8')
    // wx+ is exclusive create plus same-handle readback; an existing/partial marker is never replaced.
    const handle = await open(path, 'wx+', 0o600)
    try {
      await handle.writeFile(body)
      await handle.sync()
      const directory = await open(dirname(path), 'r')
      try { await directory.sync() } finally { await directory.close() }
      const readback = Buffer.alloc(body.length + 1)
      let read = 0
      while (read < readback.length) {
        const { bytesRead } = await handle.read(readback, read, readback.length - read, read)
        if (bytesRead === 0) break
        read += bytesRead
      }
      const stat = await handle.stat()
      if (!stat.isFile() || (stat.mode & 0o777) !== 0o600 || read !== body.length
        || !readback.subarray(0, read).equals(body)) throw new Error('desktop ROOT: attempt readback mismatch')
    } finally {
      // Close failure also denies dispatch. Preserve every marker and the process latch on failure.
      await handle.close()
    }
    const permit = Object.freeze(Object.create(null)) as RootDispatchPermit
    permits.add(permit)
    return permit
  }
}

/** Consume synchronously immediately before the original child.send control path. */
export function consumeRootDispatchPermit(permit: RootDispatchPermit): void {
  if (!permits.delete(permit)) throw new Error('desktop ROOT: dispatch permit unavailable')
}

/** Diagnostic only. MISSING/UNKNOWN never authorizes a new dispatch or creates a permit. */
export async function readRootDispatchAttempt(path: string, value: RootAcceptanceIntent): Promise<'MISSING' | 'ATTEMPTED' | 'UNKNOWN'> {
  if (!trustedPath(path)) throw new Error('desktop ROOT: invalid attempt path')
  const intent = fixedRootAcceptanceIntent(value)
  try {
    const receipt: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (!exact(receipt, ['schemaVersion', 'recordKind', 'state', 'startedAt', 'intent', 'retryAllowed'])
      || receipt.schemaVersion !== 1 || receipt.recordKind !== 'root.g4.controlled_question.dispatch_attempt'
      || receipt.state !== 'ATTEMPTED' || receipt.retryAllowed !== false || typeof receipt.startedAt !== 'string'
      || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(receipt.startedAt)
      || !Number.isFinite(Date.parse(receipt.startedAt))
      || JSON.stringify(fixedRootAcceptanceIntent(receipt.intent)) !== JSON.stringify(intent)) return 'UNKNOWN'
    return 'ATTEMPTED'
  } catch (error) {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT' ? 'MISSING' : 'UNKNOWN'
  }
}
