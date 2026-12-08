/** Persistent membership identity shared by Session and workspace records. */
import { snapshotJsonValue } from '@deepseek-ai/dsh-util-values'
import type { AccountOwner } from './types.ts'

/**
 * Snapshot a persisted owner without assigning an owner to historical records.
 * @param value - an optional owner from trusted creation metadata or stored JSON.
 * @returns a detached frozen owner, or undefined only for an absent owner.
 * @throws if a present owner is not exactly a canonical platform origin and member id.
 */
export function snapshotAccountOwner(value: unknown): AccountOwner | undefined {
  if (value === undefined) return undefined
  const owner = snapshotJsonValue(value) as Record<string, unknown> | null | undefined
  if (owner === null || typeof owner !== 'object' || Array.isArray(owner)
    || Object.keys(owner).length !== 2
    || typeof owner.platformOrigin !== 'string' || typeof owner.memberId !== 'string'
    || !owner.memberId || /\s|[\u0000-\u001f\u007f]/u.test(owner.memberId)) {
    throw new TypeError('accountOwner must contain only platformOrigin and a non-empty memberId')
  }
  const url = URL.parse(owner.platformOrigin)
  if (url === null || url.origin !== owner.platformOrigin
    || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new TypeError('accountOwner platformOrigin must be a canonical HTTPS or loopback HTTP origin')
  }
  return Object.freeze({ platformOrigin: owner.platformOrigin, memberId: owner.memberId })
}

/** A persistence operation lacks a current capability for its stored account. */
export class SessionAdmissionRejectedError extends Error {
  override readonly name = 'SessionAdmissionRejectedError'

  /** @param reason - Refusal category without identity or credential values. @param options - Optional original failure. */
  constructor(readonly reason: 'POLICY_UNAVAILABLE' | 'CAPABILITY_INVALID' | 'IDENTITY_CHANGED' | 'OWNER_MISMATCH', options?: ErrorOptions) {
    super(`session persistence admission rejected: ${reason}`, options)
  }
}
