/** Original identity and service registration captured by one Session read. */
import type { Context } from '@deepseek-ai/cordis'
import type { AccountOwner, SessionHeader } from '@deepseek-ai/dsh-session'
import type SessionPersistence from '@deepseek-ai/dsh-session-persistence'
import type { SessionReadAccess } from './cold-read.ts'
import { SessionQueryError } from './config.ts'

interface MembershipReadOwner {
  captureBusinessSession(): { readonly accountOwner: AccountOwner; assertCurrent(): void }
}

/** A read may inspect only headers belonging to its original owner. */
export interface CapturedSessionAccess extends SessionReadAccess {
  readonly persistence: SessionPersistence | undefined
  readonly restricted: boolean
  belongsTo(header: SessionHeader): boolean
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** @mode emit @param event - credential-free display generation update. */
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
    ctx.on('internal/service', name => {
      if (name === 'sessionPersistence' || name === 'membershipSession') this.epoch += 1
    })
    ctx.effect(() => () => { this.closed = true }, 'sessionQuery.readAccess')
  }

  /**
   * @param signal - cancellation shared by all awaits and retained leases.
   * @param options - control drain and caller-owned cancellation behavior; identity and registration checks remain mandatory.
   * @returns original read access; disposal always prevents new captures.
   */
  capture(signal?: AbortSignal, { drainOnDispose = false, preserveAbortReason = false }: {
    readonly drainOnDispose?: boolean
    readonly preserveAbortReason?: boolean
  } = {}): CapturedSessionAccess {
    throwIfAborted(signal, preserveAbortReason)
    const epoch = this.epoch
    const persistence = this.ctx.get('sessionPersistence')
    const persistenceIdentity = persistence?.identity
    // This Host-only capability deliberately has no dependency on the UI presenter package.
    const serviceName: string = 'membershipSession'
    const owner: MembershipReadOwner | undefined = this.ctx.get(serviceName)
    if (owner !== undefined) this.membershipRequired = true
    if (this.closed || (this.membershipRequired && owner === undefined)) throw changed()
    const member = owner?.captureBusinessSession()
    const admission = persistence?.captureAdmission()
    const accountOwner = member?.accountOwner ?? admission?.accountOwner
    if (member !== undefined && admission !== undefined
      && !sameOwner(member.accountOwner, admission.accountOwner)) throw changed()
    const access: CapturedSessionAccess = {
      persistence,
      admission,
      restricted: accountOwner !== undefined,
      assertCurrent: (header, failure) => {
        throwIfAborted(signal, preserveAbortReason)
        if ((this.closed && !drainOnDispose) || this.epoch !== epoch || this.ctx.get(serviceName) !== owner
          || this.ctx.get('sessionPersistence')?.identity !== persistenceIdentity) throw changed(failure)
        try {
          member?.assertCurrent()
          persistence?.assertAdmission(admission, header, failure)
        } catch (error: unknown) {
          throw changed(failure ?? error)
        }
        if (header !== undefined && !sameOwner(header.accountOwner, accountOwner)) throw changed(failure)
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

function changed(cause?: unknown): SessionQueryError {
  return new SessionQueryError('session read identity or service changed', 'SESSION_QUERY_PERSISTENCE_FAILED',
    cause === undefined ? undefined : { cause })
}

function throwIfAborted(signal: AbortSignal | undefined, preserveAbortReason: boolean): void {
  if (preserveAbortReason) signal?.throwIfAborted()
  if (signal?.aborted) throw new SessionQueryError('session observation was aborted', 'SESSION_QUERY_ABORTED', { cause: signal.reason })
}
