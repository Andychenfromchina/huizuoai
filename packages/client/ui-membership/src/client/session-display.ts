/** Read-only Host display mirror on the existing Remote transport; no credentials or persistence. */
import type { DirectoryAccess } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import type { SavedLoginChoice } from '../types.ts'
import type { MembershipDisplay, MembershipFailureReason, MembershipLogoutResult, MembershipOperationMethod, MembershipUnconfirmedStage, MembershipOperationRef, MembershipOperationOutcome, MembershipDisplayNotification } from '../types.ts'
/** Operation currently presented as in progress by the membership interface. */
export type MembershipOperation = 'sms' | 'login' | 'refresh' | 'logout'
/** Opt-in report of a saved-choice read: set when the read itself did not answer, as opposed to an empty store. */
export interface SavedLoginChoiceRead { unavailable?: boolean }
/** Local observation phase only; never an identity or Host operation result. */
export type MembershipRecovery = 'checking' | 'operation_pending' | 'operation_unconfirmed' | 'operation_checking' | 'operation_unrecoverable' | 'display_unavailable' | 'owner_verifying' | 'component_unavailable'
/** Latest observed result of the request to cancel sign-in. */
export type MembershipCancelStatus = 'requesting' | 'requested' | 'settled' | 'unknown' | 'cleanup_pending' | 'commit_started' | 'unsupported'
const DISPLAY_WAIT_MS = 15_000
const operationFailures: readonly MembershipFailureReason[] = ['MEMBERSHIP_RESTORE_UNAVAILABLE','MEMBERSHIP_LOGIN_RATE_LIMITED','MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE','MEMBERSHIP_LOGIN_CANCELLED','MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE','MEMBERSHIP_CREDENTIALS_UNAVAILABLE','MEMBERSHIP_SESSION_CHANGED','MEMBERSHIP_PHONE_INVALID','MEMBERSHIP_LOGIN_INPUT_INVALID','MEMBERSHIP_SMS_UNAVAILABLE','MEMBERSHIP_SESSION_UNAVAILABLE','MEMBERSHIP_LOGIN_CREDENTIALS_INVALID','MEMBERSHIP_PASSWORD_SETUP_REQUIRED','MEMBERSHIP_LOGIN_DENIED','MEMBERSHIP_LOGOUT_UNCONFIRMED','MEMBERSHIP_SESSION_EXPIRED','MEMBERSHIP_CREDENTIAL_INVALID']
/** Observed outcome of asking the Host to recover usage reporting. */
export type UsageRecoveryFeedback = 'attempted' | 'unavailable' | 'failed' | 'timeout' | 'stale'
/** Session display and the progress of member operations shown in the interface. */
export interface MembershipSessionView {
  /** In-flight explicit reporting attempt; timeout does not release this fence. */
  usageRecoveryPending: boolean
  /** Unexpected identity changes stay locked; an attributable login may rebind the workspace. */
  observedIdentityChange: boolean
  display: MembershipDisplay
  loginPending: boolean
  cancelBusy: boolean
  cancelStatus: MembershipCancelStatus | null
  busy: MembershipOperation | null
  recovery: MembershipRecovery | null
  unconfirmedStage?: MembershipUnconfirmedStage | undefined
  error: MembershipFailureReason | null
  smsExpiresAt: string | null
  logout: MembershipLogoutResult | null
}
function identityScope(display: MembershipDisplay): string | undefined {
  return display.notificationVersion===1 && typeof display.identityScope==='string' && /^[0-9a-f]{64}$/.test(display.identityScope) ? display.identityScope : undefined
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function isDisplayNotification(value: unknown, revision: number): value is MembershipDisplayNotification {
  return isRecord(value) && Object.keys(value).length === 4
    && ['identityScope', 'notificationVersion', 'revision', 'status'].every(key => Object.hasOwn(value, key))
    && Number.isSafeInteger(revision) && revision >= 0 && value.revision === revision && value.notificationVersion === 1
    && typeof value.identityScope === 'string' && /^[0-9a-f]{64}$/.test(value.identityScope)
    && ['unavailable', 'verifying', 'signed_out', 'error', 'authenticated'].some(status => status === value.status)
}
function isOwnerObserver(value: unknown): value is { record(stage: 'owner-changed', messageId: null, occurrence: null, source: null): void } {
  return isRecord(value) && Object.isFrozen(value) && typeof value.sequence === 'number'
    && Number.isSafeInteger(value.sequence) && value.sequence > 0 && typeof value.record === 'function'
}
function empty(status: MembershipDisplay['status'] = 'unavailable', revision = 0): MembershipDisplay { return { schemaVersion:1,revision,status,identity:null,availableCny:null } }
/**
 * Qualification is current Host evidence, never inferred from an error or a diagnostic file.
 * @param view - Current membership session display.
 * @returns The prior logout scope eligible for explicit recovery confirmation.
 */
export function priorLogoutRecoveryScope(view: MembershipSessionView): string | undefined {
  const display=view.display,scope=display.operationScope
  return !view.recovery && !view.busy && !view.loginPending && !view.observedIdentityChange
    && display.status==='signed_out' && display.identity===null && display.priorLogoutRecoveryAvailable===true
    && typeof scope==='string' && scope.length>0 && scope.length<=200 ? scope : undefined
}
/** A single mirror shared by account and main slots, guarded by connection epoch and Host revision. */
export class MembershipSessionDisplay {
  /** Observable session state consumed by membership views. */
  readonly source = createSnapshotStore<MembershipSessionView>(
    {
      usageRecoveryPending: false, display: empty(), observedIdentityChange: false, loginPending: false, cancelBusy: false,
      cancelStatus: null, busy: null, recovery: null, error: null, smsExpiresAt: null, logout: null,
    },
  )
  private usageFlight: object | null = null
  private firstVerifiedMemberId: string | null = null
  private epoch = 0
  private readId = 0
  private isCurrentEpoch(epoch: number): boolean { return !this.closed && this.epoch === epoch }
  private revision = -1
  private revisionScope: string | undefined
  private accessVersion = 0
  private closed = false
  private operationId = 0
  private operation: { id: number; state: 'pending' | 'unknown'; ref?: MembershipOperationRef; cancelFlight?: boolean; fromGuest?: boolean } | null = null
  private readonly waits = new Set<() => void>()
  private directorySnapshot: DirectoryAccess = { allowed: false, ownerKey: null, generation: '' }
  /** Read the same first-owner mirror without exposing account or credential data. */
  readonly directoryAccess: HostObservable<DirectoryAccess> = {
    getSnapshot: () => {
      const view = this.source.getSnapshot()
      const ownerKey = view.display.status === 'authenticated' ? view.display.identity?.memberId ?? null : null
      const allowed = !this.closed && !view.recovery && !view.busy && !view.observedIdentityChange
        && this.firstVerifiedMemberId !== null && ownerKey === this.firstVerifiedMemberId
      const generation = `${this.epoch}:${this.operationId}:${this.accessVersion}`
      if (this.directorySnapshot.generation !== generation || this.directorySnapshot.allowed !== allowed
        || this.directorySnapshot.ownerKey !== ownerKey) {
        this.directorySnapshot = { allowed, ownerKey, generation }
      }
      return this.directorySnapshot
    },
    subscribe: listener => this.source.subscribe(listener),
  }
  constructor(private readonly ctx: Context, private readonly rebindWorkspace?: (previousOwner: string, nextOwner: string) => boolean) {}
  /** Clear before reading a new transport generation; old read and command answers cannot republish. */
  reset(): void { this.disconnect();void this.load() }
  /** Drop observations as soon as the transport disconnects. */
  disconnect(): void { this.epoch++;this.readId++;this.operationId++;this.revision=-1;this.revisionScope=undefined;this.source.set({ usageRecoveryPending:!!this.usageFlight,display:empty(),observedIdentityChange:this.source.getSnapshot().observedIdentityChange,loginPending:this.isLoginPending(),cancelBusy:!!this.operation?.cancelFlight,cancelStatus:null,busy:null,recovery:this.operation ? this.operation.state==='pending'?'operation_pending':'operation_unconfirmed' : null,error:null,smsExpiresAt:null,logout:null }) }
  /**
   * Only an exact Host identity notification can preserve access during a display refresh.
   * @param revision - Membership revision announced by the Host.
   * @param event - Notification associated with the display change.
   */
  changed(revision: number, event?: unknown): void {
    if(this.closed)return
    const epoch=this.epoch
    const update = isDisplayNotification(event, revision) ? event : undefined
    const scope = identityScope(this.source.getSnapshot().display)
    const sameScope=update!==undefined && scope!==undefined && update.identityScope===scope
    // A replacement owner can restart its sequence at zero. Order only inside one verified scope.
    if(update && update.identityScope===this.revisionScope && revision<=this.revision)return
    const refresh=sameScope && update.status==='authenticated' && this.canRefreshDisplay()
    this.revision=Number.isSafeInteger(revision)&&revision>=0 ? revision : -1
    this.revisionScope=update?.identityScope
    // Revoke old checking replies even if the following display read cannot start.
    const read=refresh ? this.readId : ++this.readId
    if (!refresh) {
      this.accessVersion++
      this.source.update((s)=>{
        s.display=empty('verifying',Math.max(0,this.revision));s.smsExpiresAt=null
        if(s.recovery==='operation_checking')s.recovery=this.operation?.state==='pending'?'operation_pending':'operation_unconfirmed'
      })
    }
    if(this.isCurrentEpoch(epoch) && read===this.readId)void this.load(false,update?.identityScope)
  }
  /** A background read preserves only a previously verified current identity lifecycle. */
  private canRefreshDisplay(): boolean {
    const view=this.source.getSnapshot()
    return !this.closed && !this.operation && !view.busy && !view.recovery && !view.loginPending && !view.observedIdentityChange
      && view.display.status==='authenticated' && this.firstVerifiedMemberId!==null
      && view.display.identity?.memberId===this.firstVerifiedMemberId && identityScope(view.display)!==undefined
  }
  /** Explicit recovery reads only the original operation evidence and current display. */
  async recheck(): Promise<void> { await this.load(true) }
  private isLoginPending(): boolean {
    return !!this.operation?.ref && ['login','loginPassword','loginSaved'].includes(this.operation.ref.method)
  }
  /** Request a decision on the original ref. Only load(true) may release its fence. */
  async cancelLogin(): Promise<void> {
    const pending=this.operation,ref=pending?.ref,epoch=this.epoch
    if(this.closed || !pending || !ref || !this.isLoginPending() || pending.cancelFlight
      || ['requesting','requested','settled'].includes(this.source.getSnapshot().cancelStatus??''))return
    const current=()=>this.isCurrentEpoch(epoch) && this.operation===pending
    try {
      if(typeof this.ctx.remote.membership.cancelOperation!=='function') {
        this.source.update((s)=>{s.cancelStatus='unsupported'});return
      }
    } catch { this.source.update((s)=>{s.cancelStatus='unsupported'});return }
    pending.cancelFlight=true
    this.source.update((s)=>{s.cancelBusy=true;s.cancelStatus='requesting'})
    // Subscribers may disconnect or dispose synchronously before dispatch.
    if(!current()) { pending.cancelFlight=false;return }
    let result
    try { result=this.ctx.remote.membership.cancelOperation(ref) }
    catch { result = Promise.reject(new Error('The membership cancellation request failed.')) }
    // A presentation timeout does not permit a concurrent retry of this RPC.
    const release=()=>{
      pending.cancelFlight=false
      if(!this.closed && this.operation===pending)this.source.update((s)=>{s.cancelBusy=false})
    }
    void result.then(release,release)
    const answer=await this.wait(result)
    if(!current())return
    let status: MembershipCancelStatus='unknown'
    if(answer.kind==='result' && answer.value.ok) {
      const value: unknown = answer.value.value
      if (isRecord(value) && isRecord(value.ref) && value.ref.id === ref.id && value.ref.scope === ref.scope
        && value.ref.method === ref.method && value.ref.expectedMemberId === ref.expectedMemberId) {
        if(value.decision==='requested' || value.decision==='settled')status=value.decision
        else if(value.decision==='not_cancellable') {
          if(value.reason==='cleanup_pending' || value.reason==='commit_started')status=value.reason
          else if(value.reason==='method_not_supported')status='unsupported'
        }
      }
    }
    this.source.update((s)=>{s.cancelStatus=status})
    // An already-running evidence query retains its read guard; no cancel reply is a terminal.
    await this.load(true)
  }
  /**
   * Events and reconnection read display only; they never poll operation evidence.
   * @param checkOperation - Whether to read the status of the original pending operation.
   * @param expectedScope - Membership scope captured before starting the read.
   */
  async load(checkOperation = false, expectedScope?: string): Promise<void> {
    if(this.closed || this.source.getSnapshot().recovery==='operation_checking')return
    const epoch=this.epoch,read=++this.readId,pending=this.operation
    expectedScope ??= !checkOperation && this.canRefreshDisplay() ? identityScope(this.source.getSnapshot().display) : undefined
    const current=()=>this.isCurrentEpoch(epoch) && read===this.readId && this.operation===pending
    let terminal: Extract<MembershipOperationOutcome,{ state:'failed'|'succeeded' }> | undefined
    let checkPriorLogout=false
    if(checkOperation && pending) {
      const ref=pending.ref
      let ready=false
      try { ready=!!ref && typeof this.ctx.remote.membership.getOperation==='function' }
      catch { /* A missing Remote cannot establish the original outcome. */ }
      if(!ref || !ready) { this.readUnavailable();this.source.update((s)=>{s.recovery='operation_unrecoverable'});return }
      this.source.update((s)=>{s.busy=null;s.recovery='operation_checking'})
      if(!current())return
      let outcome
      try { outcome=await this.wait(this.ctx.remote.membership.getOperation(ref)) }
      catch { if(current())this.readUnavailable();return }
      if(!current())return
      if(outcome.kind!=='result' || !outcome.value.ok) { this.readUnavailable();return }
      const evidence=outcome.value.value
      if(evidence.ref.id!==ref.id || evidence.ref.scope!==ref.scope || evidence.ref.method!==ref.method
        || evidence.ref.expectedMemberId!==ref.expectedMemberId) { pending.state='unknown';this.readUnavailable();return }
      if(evidence.state==='failed' || evidence.state==='succeeded') {
        if((evidence.state==='failed' && !operationFailures.includes(evidence.reason))
          || (evidence.state==='failed' && evidence.reason==='MEMBERSHIP_LOGIN_CANCELLED' && !this.isLoginPending())
          || (evidence.state==='succeeded' && evidence.value.kind!==(ref.method==='requestSms'?'sms':ref.method==='logout'?'logout':'none'))) {
          pending.state='unknown';this.readUnavailable();return
        }
        terminal=evidence
      } else if(evidence.state==='unknown' && ['logout','forgetSavedAccount'].includes(ref.method)) {
        // UNKNOWN revocation is not success. The Host may nevertheless prove
        // that local credentials were cleared and offer its existing ACK flow.
        pending.state='unknown';checkPriorLogout=true
      } else {
        pending.state=evidence.state;this.readUnavailable(evidence.state==='unknown' ? evidence.unconfirmedStage : undefined);return
      }
    } else if(!pending && !this.canRefreshDisplay()) {
      // A settled signed-out display stays usable while its scope is read again: the form and an open saved-account
      // list are not interrupted by an equal refresh. Every other state is unknown until the read answers.
      const view=this.source.getSnapshot()
      if(view.busy || view.recovery || view.loginPending || view.observedIdentityChange
        || view.display.status!=='signed_out' || !view.display.operationScope)this.source.update((s)=>{s.recovery='checking'})
    }
    if(!current())return
    let result: Promise<RemoteResult<MembershipDisplay>>
    try { result=this.ctx.remote.membership.getDisplay() }
    catch { if(current())this.readUnavailable();return }
    const outcome=await this.wait(result)
    if(!current())return
    if(outcome.kind!=='result' || !outcome.value.ok) { this.readUnavailable();return }
    const display=outcome.value.value
    const envelope: unknown = display
    if (!isRecord(envelope) || envelope.schemaVersion !== 1 || !Number.isSafeInteger(display.revision) || display.revision < 0
      || (display.revision < this.revision
        && (identityScope(display) === this.revisionScope || (!checkOperation && this.revisionScope === undefined)))
      || ((display.notificationVersion!==undefined || display.identityScope!==undefined) && identityScope(display)===undefined)
      || (expectedScope!==undefined && identityScope(display)!==expectedScope)
      || (terminal && display.operationScope!==terminal.settledScope)
      || (terminal?.state==='failed' && terminal.reason==='MEMBERSHIP_LOGIN_CANCELLED'
        && (display.status!=='signed_out' || display.reason!=='login_required' || display.identity!==null))) {
      if(pending)pending.state='unknown'
      this.readUnavailable();return
    }
    const logoutRecovery=checkPriorLogout && display.status==='signed_out' && display.identity===null
      && display.priorLogoutRecoveryAvailable===true && typeof display.operationScope==='string'
      && display.operationScope.length>0 && display.operationScope.length<=200
    if(checkPriorLogout && !logoutRecovery) { this.readUnavailable();return }
    const prior = this.source.getSnapshot().display
    if (display.status !== prior.status || display.identity?.memberId !== prior.identity?.memberId
      || identityScope(display) !== identityScope(prior)) this.accessVersion++
    this.revision=display.revision;this.revisionScope=identityScope(display)
    const memberId=display.status==='authenticated'?display.identity?.memberId:undefined
    if(memberId!==undefined)this.firstVerifiedMemberId??=memberId
    let workspaceRebound=false
    // A guest login or explicit password/saved-account switch may replace the owner only after
    // its exact Host operation has settled and the old workspace has been parked.
    // A refresh, unsolicited display, failed login or uncertain operation cannot.
    if(memberId!==undefined && memberId!==this.firstVerifiedMemberId && this.firstVerifiedMemberId!==null
      && terminal?.state==='succeeded' && pending?.ref
      && ((pending.fromGuest && pending.ref.expectedMemberId===null
        && ['login','loginPassword','loginSaved'].includes(pending.ref.method))
        || ((pending.ref.method==='loginSaved' || pending.ref.method==='loginPassword')
          && pending.ref.expectedMemberId===this.firstVerifiedMemberId))) {
      let rebound=false
      try {
        rebound = this.rebindWorkspace?.(this.firstVerifiedMemberId, memberId) === true
      } catch { /* Keep the operation recoverable without replaying login. */ }
      if(!current())return
      if(!rebound) { pending.state='unknown';this.readUnavailable();return }
      this.firstVerifiedMemberId=memberId
      // The Host operation and workspace rebind have both committed. Record no account identifiers.
      try {
        if (typeof window !== 'undefined' && window.top === window &&
          window.location.protocol === 'dsh-app:' && window.location.host === 'app') {
          const descriptor = Object.getOwnPropertyDescriptor(window, 'dshSessionObservation')
          const bridge: unknown = descriptor?.value
          if (descriptor?.writable === false && !descriptor.configurable && isOwnerObserver(bridge)) {
            bridge.record('owner-changed', null, null, null)
          }
        }
      } catch { /* A failed local observer cannot change ownership or access. */ }
      workspaceRebound=true
    }
    // Retire the local wait fence only after matching operation/display reads.
    // A recoverable logout remains remote-unconfirmed; a new login still needs
    // the existing explicit, current-scope acknowledgement and Host CAS.
    if(terminal || logoutRecovery)this.operation=null
    this.source.update((s)=>{
      s.cancelBusy=!!this.operation?.cancelFlight
      if(workspaceRebound)s.observedIdentityChange=false
      else if(memberId!==undefined && memberId!==this.firstVerifiedMemberId)s.observedIdentityChange=true
      if(logoutRecovery) {
        s.loginPending=false;s.cancelBusy=false;s.cancelStatus=null;s.busy=null;s.error=null
        s.logout={ local:'signed_out',remote:'unconfirmed' }
      }
      if(terminal) {
        s.loginPending=false;s.cancelBusy=false;s.cancelStatus=null;s.unconfirmedStage=undefined
        s.busy=null;s.error=terminal.state==='failed'?terminal.reason:null
        if(terminal.state==='succeeded') {
          if(terminal.value.kind==='sms')s.smsExpiresAt=terminal.value.expiresAt
          if(terminal.value.kind==='logout')s.logout={ local:terminal.value.local,remote:terminal.value.remote }
        }
      }
      if(this.operation) {
        s.display=empty(s.busy?'verifying':'unavailable',display.revision)
        if(!s.busy)s.recovery=!this.operation.ref?'operation_unrecoverable':this.operation.state==='pending'?'operation_pending':'operation_unconfirmed'
      } else if(display.status==='verifying') {
        s.display=empty('unavailable',display.revision);s.recovery='owner_verifying'
      } else {
        s.display=display
        s.recovery=display.status==='authenticated'||display.status==='signed_out'||display.status==='error'?null:'display_unavailable'
        if(!terminal && !s.recovery && s.error==='MEMBERSHIP_SESSION_UNAVAILABLE')s.error=null
      }
    })
  }
  private readUnavailable(unconfirmedStage?: MembershipUnconfirmedStage): void {
    this.accessVersion++
    this.source.update((s)=>{
      s.cancelBusy=!!this.operation?.cancelFlight
      s.display=empty('unavailable',Math.max(0,this.revision));s.busy=null
      s.unconfirmedStage=unconfirmedStage
      s.recovery=this.operation ? !this.operation.ref?'operation_unrecoverable':this.operation.state==='pending'?'operation_pending':'operation_unconfirmed' : 'display_unavailable'
      s.error??='MEMBERSHIP_SESSION_UNAVAILABLE'
    })
  }
  /** Bound presentation waits without cancelling or declaring the underlying operation complete. */
  private wait<T>(promise: Promise<T>): Promise<{ kind:'result';value:T }|{ kind:'rejected' }|{ kind:'timeout' }> {
    return new Promise((resolve)=>{
      const finish=(value: { kind:'result';value:T }|{ kind:'rejected' }|{ kind:'timeout' })=>{
        clearTimeout(timer);this.waits.delete(expire);resolve(value)
      }
      const expire = () => { finish({ kind: 'timeout' }) }
      const timer=setTimeout(expire,DISPLAY_WAIT_MS)
      this.waits.add(expire)
      void promise.then(
        (value) => { finish({ kind: 'result', value }) },
        () => { finish({ kind: 'rejected' }) },
      )
    })
  }
  /**
   * Explicit reporting only; never infer settlement or start a second in-flight attempt.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   * @param expectedRevision - Membership revision captured when the operation was requested.
   * @returns Feedback on this recovery request for the captured member revision.
   */
  async recoverUsage(expectedMemberId: string, expectedRevision: number): Promise<UsageRecoveryFeedback> {
    const captured = this.source.getSnapshot().display, epoch = this.epoch
    const current = () => {
      const view = this.source.getSnapshot()
      return this.isCurrentEpoch(epoch) && view.display === captured
        && (this.ctx.get('connection') as ConnectionHandle).state.getSnapshot() === 'connected'
        && view.display.status === 'authenticated' && view.display.identity?.memberId === expectedMemberId
        && view.display.revision === expectedRevision && !view.busy && !view.recovery && !view.observedIdentityChange
    }
    if (!current()) return 'stale'
    if (this.usageFlight) return 'timeout'
    let remote: Context['remote']['membership']
    try {
      remote = this.ctx.remote.membership
      if (typeof remote.recoverUsage !== 'function') return 'unavailable'
    } catch { return 'unavailable' }
    const flight = {}
    this.usageFlight = flight
    const release = () => {
      if (this.usageFlight !== flight) return
      this.usageFlight = null
      if (!this.closed) this.source.update((s) => { s.usageRecoveryPending = false })
    }
    this.source.update((s) => { s.usageRecoveryPending = true })
    // A synchronous subscriber can reset/dispose between the click and dispatch.
    if (!current()) { release(); return 'stale' }
    let result: ReturnType<typeof remote.recoverUsage>
    try { result = remote.recoverUsage(expectedMemberId, expectedRevision) }
    catch { result = Promise.reject(new Error('The usage recovery request failed.')) }
    void result.then(release, release)
    const answer = await this.wait(result)
    if (!current()) return 'stale'
    if (answer.kind === 'timeout') return 'timeout'
    if (answer.kind !== 'result') return 'failed'
    const reply: unknown = answer.value
    if (!isRecord(reply)) return 'failed'
    if (reply.ok !== true) {
      const error = reply.error
      return reply.ok === false && isRecord(error) && error.code === 'membership/rejected' && isRecord(error.details)
        && error.details.reason === 'MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE' ? 'unavailable' : 'failed'
    }
    const value = reply.value
    if (!isRecord(value) || Object.keys(value).length !== 3 || !['memberId', 'outcome', 'revision'].every(key => Object.hasOwn(value, key))
      || value.memberId !== expectedMemberId || value.revision !== expectedRevision || value.outcome !== 'attempted') return 'failed'
    return 'attempted'
  }
  /**
   * Bounded, read-only form choices; late replies cannot cross a transport or owner change.
   *
   * @param read - optional report for the picker; every outcome without choices still returns a plain empty array.
   * @returns Available sign-in choices for the current, still-matching membership scope.
   */
  async getSavedLoginChoices(read?: SavedLoginChoiceRead): Promise<SavedLoginChoice[]> {
    const view = this.source.getSnapshot(), display = view.display, epoch = this.epoch
    const expectedMemberId = display.identity?.memberId ?? null, expectedScope = display.operationScope
    // A display refresh republishes an equal snapshot as a new object. The reply stays valid for the same
    // scope, owner and revision; a different owner, scope or revision still discards it.
    const current = () => {
      const next = this.source.getSnapshot()
      return this.isCurrentEpoch(epoch) && next.display.operationScope === expectedScope
        && (next.display.identity?.memberId ?? null) === expectedMemberId && next.display.revision === display.revision && !this.operation
        && !next.busy && !next.recovery && !next.loginPending && !next.observedIdentityChange
        && ['signed_out', 'authenticated', 'error'].includes(next.display.status)
    }
    if (!expectedScope || !current()) return []
    try {
      // From here an empty result without choices means the read did not answer; a reply for another owner,
      // scope or revision is discarded without that report.
      if (read) read.unavailable = true
      const remote = this.ctx.remote.membership
      if (typeof remote.getSavedLoginChoices !== 'function') return []
      const result = await this.wait(remote.getSavedLoginChoices(expectedMemberId, expectedScope))
      if (!current()) { if (read) read.unavailable = false; return [] }
      if (result.kind !== 'result' || !result.value.ok) return []
      const choices = result.value.value
      if (!Array.isArray(choices) || choices.length > 16) return []
      const ids = new Set<string>()
      for (const choice of choices) {
        const metadata = display.rememberedAccounts?.find(account => account.id === choice.id)
        if (Object.keys(choice).sort().join(',') !== 'current,id,lastUsedAt,needsPassword,phone'
          || !metadata || ids.has(choice.id) || typeof choice.phone !== 'string' || !/^1\d{10}$/.test(choice.phone)
          || metadata.maskedPhone !== `${choice.phone.slice(0, 3)}****${choice.phone.slice(-4)}`
          || choice.lastUsedAt !== metadata.lastUsedAt || choice.needsPassword !== metadata.needsPassword
          || choice.current !== !!metadata.current) return []
        ids.add(choice.id)
      }
      if (read) read.unavailable = false
      return choices
    } catch { return [] }
  }
  /**
   * Send only user-entered phone, the observed owner and a unique operation reference.
   * @param phone - Phone number entered for sign-in.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   */
  async requestSms(phone: string, expectedMemberId: string | null): Promise<void> {
    await this.perform('sms','requestSms',expectedMemberId,ref=>this.ctx.remote.membership.requestSms(phone,expectedMemberId,ref))
  }
  /**
   * The Host owns authentication, persistence and attributable completion evidence.
   * @param phone - Phone number entered for sign-in.
   * @param code - Verification code entered for this login.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   */
  async login(phone: string, code: string, expectedMemberId: string | null): Promise<void> {
    await this.perform('login','login',expectedMemberId,ref=>this.ctx.remote.membership.login(phone,code,expectedMemberId,ref))
  }
  /**
   * Passwords remain in the original call closure, never in the pending operation.
   * @param phone - Phone number entered for sign-in.
   * @param password - Password supplied for this sign-in.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   * @param acknowledgedLogoutScope - Prior logout scope explicitly acknowledged by the member.
   * @param rememberPassword - Whether the member requested that the Host retain the credential.
   */
  async loginPassword(
    phone: string,
    password: string,
    expectedMemberId: string | null,
    acknowledgedLogoutScope?: string,
    rememberPassword?: boolean,
  ): Promise<void> {
    const view=this.source.getSnapshot(),eligibleScope=priorLogoutRecoveryScope(view)
    if(acknowledgedLogoutScope!==undefined && (expectedMemberId!==null || acknowledgedLogoutScope!==eligibleScope))return
    if(view.display.priorLogoutRecoveryAvailable===true && acknowledgedLogoutScope===undefined)return
    await this.perform('login','loginPassword',expectedMemberId,ref=>this.ctx.remote.membership.loginPassword(
      phone,password,expectedMemberId,ref,acknowledgedLogoutScope===undefined?undefined:true,rememberPassword))
  }
  /**
   * Sign in with the selected Host-held account reference.
   * @param accountId - Opaque saved-account reference issued by the Host.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   * @param acknowledgedLogoutScope - Previously displayed logout recovery scope acknowledged for sign-in.
   */
  async loginSaved(accountId: string, expectedMemberId: string | null, acknowledgedLogoutScope?: string): Promise<void> {
    const view=this.source.getSnapshot(),eligibleScope=priorLogoutRecoveryScope(view)
    if(acknowledgedLogoutScope!==undefined&&(expectedMemberId!==null||acknowledgedLogoutScope!==eligibleScope))return
    if(view.display.priorLogoutRecoveryAvailable===true&&acknowledgedLogoutScope===undefined)return
    await this.perform('login','loginSaved',expectedMemberId,ref=>this.ctx.remote.membership.loginSaved(
      accountId,expectedMemberId,ref,acknowledgedLogoutScope===undefined?undefined:true))
  }
  /**
   * Ask the Host to remove the selected saved account.
   * @param accountId - Opaque saved-account reference issued by the Host.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   */
  async forgetSavedAccount(accountId: string, expectedMemberId: string | null): Promise<void> {
    await this.perform('refresh','forgetSavedAccount',expectedMemberId,ref=>this.ctx.remote.membership.forgetSavedAccount(accountId,expectedMemberId,ref))
  }
  /**
   * Capture expectedMemberId at the action boundary, never from a late response.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   */
  async refresh(expectedMemberId: string | null): Promise<void> {
    await this.perform('refresh','refresh',expectedMemberId,ref=>this.ctx.remote.membership.refresh(expectedMemberId,ref))
  }
  /**
   * Unknown remote revocation cannot be promoted to a successful operation.
   * @param expectedMemberId - Member identity captured when the caller initiated the operation.
   */
  async logout(expectedMemberId: string): Promise<void> {
    await this.perform('logout','logout',expectedMemberId,ref=>this.ctx.remote.membership.logout(expectedMemberId,ref))
  }
  /** Drop publications and UI timers; disposal does not assert completion of a Host operation. */
  dispose(): void {
    this.closed=true;this.epoch++;this.readId++;this.operationId++
    for(const expire of this.waits)expire()
    this.source.set(
      {
        usageRecoveryPending: false, display: empty(), observedIdentityChange: this.source.getSnapshot().observedIdentityChange,
        loginPending: false, cancelBusy: false, cancelStatus: null, busy: null, recovery: null,
        error: null, smsExpiresAt: null, logout: null,
      },
    )
  }
  private async perform(operation: MembershipOperation, method: MembershipOperationMethod, expectedMemberId: string | null,
    call: (ref: MembershipOperationRef)=>Promise<RemoteResult<unknown>>): Promise<void> {
    const view=this.source.getSnapshot()
    if(this.closed || this.operation || view.busy || view.recovery || view.observedIdentityChange
      || !['signed_out','authenticated','error'].includes(view.display.status))return
    let ref: MembershipOperationRef | undefined
    try {
      const scope=view.display.operationScope
      if(typeof scope==='string' && scope.length>0 && scope.length<=200
        && (expectedMemberId===null || (expectedMemberId.length>0 && expectedMemberId.length<=200))
        && typeof this.ctx.remote.membership[method] === 'function'
        && typeof this.ctx.remote.membership.getOperation==='function'
        && typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
        ref={ id:randomUUID(),scope,method,expectedMemberId }
      }
    } catch { /* Capability lookup failed before any mutation or fence was created. */ }
    if(!ref) {
      this.source.update((s)=>{s.busy=null;s.display=empty('unavailable',Math.max(0,this.revision));s.recovery='component_unavailable'})
      return
    }
    const epoch=this.epoch,id=++this.operationId
    const pending={ id,state:'pending' as 'pending'|'unknown',ref,fromGuest:(view.display.status==='signed_out' || view.display.status==='error') && view.display.identity===null }
    this.operation=pending;this.readId++
    this.source.update((s)=>{s.loginPending=this.isLoginPending();s.cancelBusy=false;s.cancelStatus=null;s.busy=operation;s.error=null;s.logout=null;s.unconfirmedStage=undefined;if(operation!=='sms')s.display=empty('verifying',Math.max(0,this.revision))})
    if (!this.isCurrentEpoch(epoch) || id !== this.operationId) {
      this.operation = null
      void this.load()
      return
    }
    // Even a delivered Remote answer needs the Host's attributable evidence.
    const completed=async (unknown: boolean)=>{
      if(this.closed || this.operation!==pending || epoch!==this.epoch || id!==this.operationId)return
      if(unknown)pending.state='unknown'
      if(this.source.getSnapshot().recovery!=='operation_checking')this.readUnavailable()
      await this.load(true)
    }
    let result: Promise<RemoteResult<unknown>>
    try { result=call(ref) }
    catch { result = Promise.reject(new Error('The membership operation failed.')) }
    const completion=result.then(value=>completed(!value.ok),()=>completed(true))
    const outcome=await this.wait(completion)
    if (outcome.kind !== 'result' && this.isCurrentEpoch(epoch) && this.operation === pending
      && this.source.getSnapshot().recovery!=='operation_checking') {
      if(outcome.kind==='rejected')pending.state='unknown'
      this.readUnavailable()
      void this.load(true)
    }
  }
}
