/** Original identity and service registration captured by one Session read. */
import type { Context } from '@deepseek-ai/cordis'
import type { AccountOwner, SessionHeader } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionReadAccess } from './cold-read.ts'
import { SessionQueryError } from './config.ts'

interface MembershipReadOwner {
  captureBusinessSession(): { readonly accountOwner: AccountOwner; assertCurrent(): void }
}

/** Recognize the Host identity service before using its read capability. */
function hasMembershipCapture(value: unknown): value is MembershipReadOwner {
  return typeof value === 'object' && value !== null && 'captureBusinessSession' in value
    && typeof value.captureBusinessSession === 'function'
}

/** A read may inspect only headers belonging to its original owner. */
export interface CapturedSessionAccess extends SessionReadAccess {
  readonly persistence: SessionPersistence | undefined
  readonly restricted: boolean
  belongsTo(header: SessionHeader): boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A membership display revision changed; readers may invalidate stale owner-scoped data.
     * @mode emit
     * @param event - credential-free display generation update.
     */
    'membership-session/display-updated'(event: { revision: number }): void
  }
}

/** Shares registration invalidation across corpus, point reads, and control streams. */
export class SessionAccessScope {
  private epoch = 0
  private membershipRequired = false
  private closed = false

  /** @param ctx - Host owning the optional persistence and membership services. */
  constructor(private readonly ctx: Context) {
    ctx.on('internal/service', (name) => {
      if (name === 'sessionPersistence' || name === 'membershipSession') this.epoch += 1
    })
    ctx.effect(() => () => { this.closed = true }, 'sessionQuery.readAccess')
  }

  /**
   * Capture the current session read authority and its cancellation lifetime.
   * @param signal - cancellation shared by all awaits and retained leases.
   * @param options - control drain and caller-owned cancellation behavior; identity and registration checks remain mandatory.
   * @returns original read access; disposal always prevents new captures.
   */
  capture(signal?: AbortSignal, options: {
    readonly drainOnDispose?: boolean
    readonly preserveAbortReason?: boolean
  } = {}): CapturedSessionAccess {
    const { drainOnDispose = false, preserveAbortReason = false } = options
    throwIfAborted(signal, preserveAbortReason)
    const epoch = this.epoch
    const persistence = this.ctx.get('sessionPersistence')
    const persistenceIdentity = persistence?.identity
    // This Host-only capability deliberately has no dependency on the UI presenter package.
    const serviceName: string = 'membershipSession'
    const owner: unknown = this.ctx.get(serviceName)
    if (owner !== undefined) this.membershipRequired = true
    if (this.closed) throw changed(undefined, 'ACCESS_SCOPE_CLOSED')
    if (this.membershipRequired && owner === undefined) throw changed(undefined, 'MEMBERSHIP_SERVICE_REQUIRED')
    if (owner !== undefined && !hasMembershipCapture(owner)) throw changed(undefined, 'MEMBERSHIP_SERVICE_REQUIRED')
    const member = owner?.captureBusinessSession()
    const admissionChecks: Partial<Pick<SessionPersistence, 'captureAdmission' | 'assertAdmission'>> | undefined = persistence
    const admission = admissionChecks?.captureAdmission?.()
    const accountOwner = member?.accountOwner ?? admission?.accountOwner
    if (member !== undefined && admission !== undefined
      && !sameOwner(member.accountOwner, admission.accountOwner)) throw changed(undefined, 'MEMBER_ADMISSION_OWNER_MISMATCH')
    const access: CapturedSessionAccess = {
      persistence,
      admission,
      restricted: accountOwner !== undefined,
      assertCurrent: (header, failure) => {
        throwIfAborted(signal, preserveAbortReason)
        if (this.closed && !drainOnDispose) throw changed(failure, 'ACCESS_SCOPE_CLOSED')
        if (this.epoch !== epoch) throw changed(failure, 'READ_EPOCH_CHANGED')
        if (this.ctx.get(serviceName) !== owner) throw changed(failure, 'MEMBERSHIP_SERVICE_CHANGED')
        if (this.ctx.get('sessionPersistence')?.identity !== persistenceIdentity) {
          throw changed(failure, 'PERSISTENCE_SERVICE_CHANGED')
        }
        try {
          member?.assertCurrent()
          admissionChecks?.assertAdmission?.(admission, header, failure)
        } catch (error: unknown) {
          throw changed(failure ?? error, 'ADMISSION_ASSERT_FAILED')
        }
        if (header !== undefined && !sameOwner(header.accountOwner, accountOwner)) {
          throw changed(failure, 'SESSION_OWNER_MISMATCH')
        }
      },
      belongsTo(header) {
        access.assertCurrent()
        return sameOwner(header.accountOwner, accountOwner)
      },
    }
    access.assertCurrent()
    return access
  }
}

function sameOwner(a: AccountOwner | undefined, b: AccountOwner | undefined): boolean {
  return a === undefined ? b === undefined
    : b !== undefined && a.platformOrigin === b.platformOrigin && a.memberId === b.memberId
}

type AccessFailureStage = 'ACCESS_SCOPE_CLOSED' | 'MEMBERSHIP_SERVICE_REQUIRED' | 'MEMBER_ADMISSION_OWNER_MISMATCH'
  | 'READ_EPOCH_CHANGED' | 'MEMBERSHIP_SERVICE_CHANGED' | 'PERSISTENCE_SERVICE_CHANGED'
  | 'ADMISSION_ASSERT_FAILED' | 'SESSION_OWNER_MISMATCH'

function changed(cause: unknown, stage: AccessFailureStage): SessionQueryError {
  return new SessionQueryError(`session read identity or service changed: ${stage}`, 'SESSION_QUERY_PERSISTENCE_FAILED',
    cause === undefined ? undefined : { cause })
}

function throwIfAborted(signal: AbortSignal | undefined, preserveAbortReason: boolean): void {
  if (preserveAbortReason) signal?.throwIfAborted()
  if (signal?.aborted) throw new SessionQueryError('session observation was aborted', 'SESSION_QUERY_ABORTED', { cause: signal.reason })
}
