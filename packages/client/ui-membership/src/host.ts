/** Native Remote presentation adapter; ROOT owns identity, credentials and platform HTTP. */
import type { Context } from '@deepseek-ai/cordis'
import type { SavedLoginChoice } from './types.ts'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { MembershipDisplay, MembershipEffectiveStatus, MembershipFailureReason, MembershipLogoutResult, MembershipSmsResult, MembershipConnectionCheckResult, MembershipOperationRef, MembershipOperationMethod, MembershipOperationOutcome, MembershipCancelResult, MembershipUsageRecoveryResult, MembershipUsageReceiptResult, MembershipUsageReplayResult } from './types.ts'
import type { MemberLedgerQuery, MemberLedgerPageResult, MemberLedgerDetailResult, MemberNotificationsResult, MemberReadIdentity, MembershipSessionOwner, MemberTurnQuery, MemberTurnRequestsResult, MemberTurnRequestLedgerPageResult } from './types.ts'
export type * from './types.ts'
const failures: readonly MembershipFailureReason[] = ['MEMBERSHIP_RESTORE_UNAVAILABLE','MEMBERSHIP_LOGIN_RATE_LIMITED','MEMBERSHIP_LOGIN_IDENTITY_UNAVAILABLE','MEMBERSHIP_LOGIN_CANCELLED','MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE','MEMBERSHIP_CREDENTIALS_UNAVAILABLE','MEMBERSHIP_SESSION_CHANGED','MEMBERSHIP_PHONE_INVALID','MEMBERSHIP_LOGIN_INPUT_INVALID','MEMBERSHIP_SMS_UNAVAILABLE','MEMBERSHIP_SESSION_UNAVAILABLE','MEMBERSHIP_LOGIN_CREDENTIALS_INVALID','MEMBERSHIP_PASSWORD_SETUP_REQUIRED','MEMBERSHIP_LOGIN_DENIED','MEMBERSHIP_LOGOUT_UNCONFIRMED','MEMBERSHIP_SESSION_EXPIRED','MEMBERSHIP_CREDENTIAL_INVALID']
const readFailures: readonly MembershipFailureReason[] = [...failures, 'MEMBERSHIP_LOGIN_REQUIRED','MEMBERSHIP_READ_SESSION_CHANGED','MEMBERSHIP_READ_ABORTED','MEMBERSHIP_LEDGER_QUERY_INVALID','MEMBERSHIP_LEDGER_CURSOR_INVALID','MEMBERSHIP_LEDGER_ID_INVALID','MEMBERSHIP_READ_CONTRACT_INVALID','MEMBERSHIP_READ_FAILED','MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE','MEMBERSHIP_USAGE_RECOVERY_FAILED','LEDGER_ENTRY_NOT_FOUND','INVALID_LEDGER_CURSOR','INVALID_LEDGER_QUERY','INVALID_LEDGER_ID']
const statuses = ['unavailable','verifying','signed_out','error','authenticated'] as const
const effective: readonly MembershipEffectiveStatus[] = ['active','balance_paused','service_opening','manual_frozen','disabled','freeze_reason_unknown']
function rejected(reason: MembershipFailureReason = 'MEMBERSHIP_SESSION_UNAVAILABLE'): RemoteError<'membership/rejected'> { return new RemoteError('membership/rejected','Membership operation unavailable.',{ reason }) }
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function record(value: unknown): Record<string, unknown> { if (!isRecord(value)) throw rejected(); return value }
function failureCode(error: unknown): unknown {
  if (!error || (typeof error !== 'object' && typeof error !== 'function') || !('code' in error)) return undefined
  if (error.code !== 'membership/rejected') return error.code
  if (!('details' in error)) return undefined
  const details = error.details
  return details && (typeof details === 'object' || typeof details === 'function') && 'reason' in details ? details.reason : undefined
}
function string(value: unknown): string { if (typeof value !== 'string' || value.length > 200) throw rejected();return value }
function decimal(value: unknown): string { const s=string(value);if (!/^-?\d+(?:\.\d+)?$/.test(s)) throw rejected();return s }
const operationMethods: readonly MembershipOperationMethod[] = ['requestSms','login','loginPassword','loginSaved','forgetSavedAccount','refresh','logout']
function scope(value: unknown): string { const result=string(value);if(!result)throw rejected();return result }
/** Reject malformed references before invoking the owner; preserve the caller's exact identity. */
function operationRef(value: unknown, method?: MembershipOperationMethod, expectedMemberId?: string | null): MembershipOperationRef {
  const v=record(value)
  if(Object.keys(v).length!==4 || Object.keys(v).some(key=>!['id','scope','method','expectedMemberId'].includes(key))
    || typeof v.id!=='string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.id)
    || !operationMethods.includes(v.method as MembershipOperationMethod)
    || (v.expectedMemberId!==null && (typeof v.expectedMemberId!=='string'||!v.expectedMemberId||v.expectedMemberId.length>200))
    || (method!==undefined && (v.method!==method || v.expectedMemberId!==expectedMemberId)))throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
  return Object.freeze({
    id:v.id,scope:scope(v.scope),method:v.method as MembershipOperationMethod,expectedMemberId:v.expectedMemberId,
  })
}
/**
 * Project only a matching operation's credential-free result; a different reference is never evidence.
 * @param value - Untrusted operation result supplied by the membership owner.
 * @param ref - Identity, method, and member scope of the original operation.
 * @returns Validated operation outcome for the original operation reference.
 */
export function safeOperation(value: unknown, ref: MembershipOperationRef): MembershipOperationOutcome {
  const v=record(value),echo=operationRef(v.ref)
  if(echo.id!==ref.id || echo.scope!==ref.scope || echo.method!==ref.method || echo.expectedMemberId!==ref.expectedMemberId)return { ref,state:'unknown' }
  if(v.state==='pending')return { ref,state:'pending' }
  if(v.state==='unknown')return { ref,state:'unknown',
    ...(['login','loginPassword','loginSaved'].includes(ref.method)
      && (v.unconfirmedStage==='credential_commit' || v.unconfirmedStage==='password_transport')
      ? { unconfirmedStage:v.unconfirmedStage } : {}) }
  const settledScope=scope(v.settledScope)
  if(v.state==='failed') {
    const reason=failures.find(item=>item===v.reason)
    if(!reason || (reason==='MEMBERSHIP_LOGIN_CANCELLED' && !['login','loginPassword','loginSaved'].includes(ref.method)))throw rejected()
    return { ref,state:'failed',settledScope,reason }
  }
  if(v.state!=='succeeded')throw rejected()
  const result=record(v.value)
  if(ref.method==='requestSms') {
    if(result.kind!=='sms'||result.sent!==true||typeof result.expiresAt!=='string'||result.expiresAt.length>200||!Number.isFinite(Date.parse(result.expiresAt)))throw rejected()
    return { ref,state:'succeeded',settledScope,value:{ kind:'sms',sent:true,expiresAt:result.expiresAt } }
  }
  if(ref.method==='logout') {
    if(result.kind!=='logout'||result.local!=='signed_out'||(result.remote!=='revoked'&&result.remote!=='not_requested'))throw rejected()
    return { ref,state:'succeeded',settledScope,value:{ kind:'logout',local:'signed_out',remote:result.remote } }
  }
  if(result.kind!=='none')throw rejected()
  return { ref,state:'succeeded',settledScope,value:{ kind:'none' } }
}
/**
 * Select and validate every outgoing field; an over-wide owner object cannot leak credentials.
 * @param value - Display data supplied by the membership owner.
 * @returns Credential-free membership display after validation.
 */
export function safeDisplay(value: unknown): MembershipDisplay {
  const v=record(value)
  if (v.schemaVersion!==1 || !Number.isSafeInteger(v.revision) || (v.revision as number)<0 || !statuses.includes(v.status as MembershipDisplay['status'])) throw rejected()
  const base: MembershipDisplay={ schemaVersion:1,revision:v.revision as number,status:v.status as MembershipDisplay['status'],identity:null,availableCny:null }
  if (v.operationScope!==undefined)base.operationScope=scope(v.operationScope)
  if (v.notificationVersion!==undefined || v.identityScope!==undefined) {
    if(v.notificationVersion!==1 || typeof v.identityScope!=='string' || !/^[0-9a-f]{64}$/.test(v.identityScope))throw rejected()
    base.notificationVersion=1;base.identityScope=v.identityScope
  }
  if (v.priorLogoutRecoveryAvailable!==undefined) {
    if(typeof v.priorLogoutRecoveryAvailable!=='boolean'
      || (v.priorLogoutRecoveryAvailable && (base.status!=='signed_out' || v.identity!==null || !base.operationScope)))throw rejected()
    base.priorLogoutRecoveryAvailable=v.priorLogoutRecoveryAvailable
  }
  if (base.status==='signed_out' && v.reason!==undefined) {
    if(v.reason!=='login_required' && v.reason!=='session_expired')throw rejected()
    base.reason=v.reason
  }
  if (base.status==='error' && v.reason==='restore_unavailable')base.reason=v.reason
  if(v.rememberedAccounts!==undefined) {
    if(!Array.isArray(v.rememberedAccounts)||v.rememberedAccounts.length>16)throw rejected()
    const ids=new Set<string>()
    base.rememberedAccounts=v.rememberedAccounts.map((value)=>{
      const account=record(value),id=string(account.id),maskedPhone=string(account.maskedPhone),lastUsedAt=string(account.lastUsedAt)
      if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)||ids.has(id)
        ||!/^1\d{2}\*{4}\d{4}$/.test(maskedPhone)||!Number.isFinite(Date.parse(lastUsedAt))||typeof account.needsPassword!=='boolean'
        ||account.current!==undefined&&typeof account.current!=='boolean')throw rejected()
      ids.add(id)
      return { id,maskedPhone,lastUsedAt,needsPassword:account.needsPassword,...account.current===undefined?{}:{ current:account.current } }
    })
  }
  if(v.passwordStorageStatus!==undefined) {
    if(v.passwordStorageStatus!=='saved'&&v.passwordStorageStatus!=='not_saved')throw rejected()
    base.passwordStorageStatus=v.passwordStorageStatus
  }
  if(v.sessionPersistence!==undefined) {
    if(v.sessionPersistence!=='temporary')throw rejected()
    base.sessionPersistence='temporary'
  }
  if (base.status!=='authenticated') return base
  if (v.billingRefreshStatus !== undefined) {
    if (v.billingRefreshStatus !== 'refreshing' && v.billingRefreshStatus !== 'ready' && v.billingRefreshStatus !== 'failed') throw rejected()
    base.billingRefreshStatus = v.billingRefreshStatus
  }
  const identity=record(v.identity),account=record(v.account),maskedPhone=string(identity.maskedPhone),memberId=string(identity.memberId)
  if (!memberId || !/^(?:\d{3}\*{4}\d{4}|\*{4})$/.test(maskedPhone) || !effective.includes(account.effectiveStatus as MembershipEffectiveStatus) || typeof account.canTopup!=='boolean' || typeof account.canLogin!=='boolean') throw rejected()
  return {
    ...base,
    identity:{ memberId,maskedPhone },
    availableCny:decimal(v.availableCny),
    account:{
      effectiveStatus:account.effectiveStatus as MembershipEffectiveStatus,canTopup:account.canTopup,canLogin:account.canLogin,
      reservedCny:decimal(account.reservedCny),accessCode:string(account.accessCode),nextAction:string(account.nextAction),
      topupReason:account.topupReason===null?null:string(account.topupReason),
    },
  }
}
declare module '@deepseek-ai/cordis' { interface Context { membershipController: MembershipController } }
/** Register a Remote even when native/BYOK has no owner; no endpoint is inferred. */
export class MembershipController extends TypertRemoteService {
  constructor(ctx: Context) { super(ctx,'membershipController',{ namespace:'membership' }) }
  private operationOwnerCheck(): (() => boolean) | undefined {
    const registration = this.ctx.reflect._getImpl('membershipSession')
    if (!registration) return undefined
    const value: unknown = registration.value
    return () => this.ctx.reflect._getImpl('membershipSession') === registration && registration.value === value
  }

  /** Generated object codecs may strip keys; inspect the original call before owner admission. */
  private captureOperation(value: unknown, method: MembershipOperationMethod | 'getOperation' | 'cancelOperation', expectedMemberId?: string | null): MembershipOperationRef | undefined {
    const invocation=this.ctx.invocation
    const query=method==='getOperation' || method==='cancelOperation'
    let raw=value
    if(invocation) {
      if(invocation.service!=='membershipController' || invocation.request.namespace!=='membership' || invocation.request.method!==method)throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
      raw=invocation.request.args[query?'ref':'operation']
    }
    if(!query && raw===undefined && value===undefined)return undefined
    const mutation=query?undefined:method
    const captured=operationRef(raw,mutation,expectedMemberId),decoded=operationRef(value,mutation,expectedMemberId)
    if(captured.id!==decoded.id || captured.scope!==decoded.scope || captured.method!==decoded.method || captured.expectedMemberId!==decoded.expectedMemberId)throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    return captured
  }
  /**
  * Return a safe snapshot, or explicit unavailable while the trusted owner is absent.
Delegate this operation to the exact trusted membership owner.
  * @returns - MembershipDisplay
  */
  @Remote
  getDisplay(): MembershipDisplay {
    const owner=this.ctx.get('membershipSession')
    return owner ? safeDisplay(owner.getDisplay()) : { schemaVersion:1,revision:0,status:'unavailable',identity:null,availableCny:null }
  }
  /**
   * This explicit form read returns phone numbers, never credentials or general display data.
   * @param expectedMemberId - Member shown on the requesting login form, or null when signed out.
   * @param expectedScope - Membership scope captured by the login form.
   * @returns Saved phone choices visible in that member and scope.
   */
  @Remote
  getSavedLoginChoices(expectedMemberId: string | null, expectedScope: string): SavedLoginChoice[] {
    if (expectedMemberId !== null && !string(expectedMemberId)) throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    scope(expectedScope)
    const invocation = this.ctx.invocation
    if (invocation && (invocation.service !== 'membershipController' || invocation.request.namespace !== 'membership'
      || invocation.request.method !== 'getSavedLoginChoices'
      || Object.keys(invocation.request.args).sort().join(',') !== 'expectedMemberId,expectedScope'
      || invocation.request.args.expectedMemberId !== expectedMemberId || invocation.request.args.expectedScope !== expectedScope)) {
      throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    }
    const owner = this.ctx.get('membershipSession')
    if (!owner?.getSavedLoginChoices) throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE')
    try {
      const result = owner.getSavedLoginChoices(expectedMemberId, expectedScope)
      if (!Array.isArray(result) || result.length > 16) throw rejected()
      const ids = new Set<string>()
      return result.map((value) => {
        const v = record(value)
        if (Object.keys(v).sort().join(',') !== 'current,id,lastUsedAt,needsPassword,phone'
          || typeof v.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v.id) || ids.has(v.id)
          || typeof v.phone !== 'string' || !/^1\d{10}$/.test(v.phone)
          || typeof v.lastUsedAt !== 'string' || !Number.isFinite(Date.parse(v.lastUsedAt))
          || typeof v.needsPassword !== 'boolean' || typeof v.current !== 'boolean') throw rejected()
        ids.add(v.id)
        return { id: v.id, phone: v.phone, lastUsedAt: v.lastUsedAt, needsPassword: v.needsPassword, current: v.current }
      })
    } catch { throw rejected('MEMBERSHIP_SESSION_CHANGED') }
  }
  /**
  * Read only the original owner's in-memory evidence; never infer it from the current display.
Delegate this operation to the exact trusted membership owner.
  * @param ref - original operation reference
  * @returns - Promise<MembershipOperationOutcome>
  */
  @Remote
  async getOperation(ref: MembershipOperationRef): Promise<MembershipOperationOutcome> {
    const captured=this.captureOperation(ref,'getOperation')
    if(!captured)throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    const unknown: MembershipOperationOutcome={ ref:captured,state:'unknown' }
    const codec=this.ctx.get('typert')?.local.get('membership/getOperation')?.result
    if(!codec||codec.mode!=='strict')throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
    const project=(value: MembershipOperationOutcome): MembershipOperationOutcome=>{
      try{return codec.create().parse(value) as MembershipOperationOutcome}catch{throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')}
    }
    const current = this.operationOwnerCheck()
    if (!current) return project(unknown)
    try {
      const owner=this.ctx.get('membershipSession')
      if(!owner || typeof owner.getOperation!=='function' || !current())return project(unknown)
      const result=await owner.getOperation(captured)
      if(!current())return project(unknown)
      const safe=project(safeOperation(result,captured))
      return current()?safe:project(unknown)
    } catch {
      if(!current())return project(unknown)
      throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
    }
  }
  /**
  * Request cancellation of the original attempt; only its later operation receipt establishes completion.
Delegate this operation to the exact trusted membership owner.
  * @param ref - original operation reference
  * @returns - Promise<MembershipCancelResult>
  */
  @Remote
  async cancelOperation(ref: MembershipOperationRef): Promise<MembershipCancelResult> {
    const captured=this.captureOperation(ref,'cancelOperation')
    if(!captured)throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    const unknown: MembershipCancelResult={ ref:captured,decision:'unknown' }
    const codec=this.ctx.get('typert')?.local.get('membership/cancelOperation')?.result
    if(!codec||codec.mode!=='strict')throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
    const project=(value: MembershipCancelResult): MembershipCancelResult=>{
      try{return codec.create().parse(value) as MembershipCancelResult}catch{throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')}
    }
    const current = this.operationOwnerCheck()
    if (!current) return project(unknown)
    try {
      const owner=this.ctx.get('membershipSession')
      if(!owner || typeof owner.cancelOperation!=='function' || !current())return project(unknown)
      const value=record(await owner.cancelOperation(captured))
      if(!current())return project(unknown)
      const echo=operationRef(value.ref)
      if(echo.id!==captured.id || echo.scope!==captured.scope || echo.method!==captured.method
        || echo.expectedMemberId!==captured.expectedMemberId)return project(unknown)
      const login=['login','loginPassword','loginSaved'].includes(captured.method)
      if((value.decision==='requested' && !login)
        || (value.decision==='not_cancellable' && (value.reason==='method_not_supported'?login:!login)))throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
      let safe: MembershipCancelResult
      if(value.decision==='requested' || value.decision==='settled' || value.decision==='unknown')safe={ ref:captured,decision:value.decision }
      else if(value.decision==='not_cancellable' && (value.reason==='cleanup_pending' || value.reason==='commit_started' || value.reason==='method_not_supported'))safe={ ref:captured,decision:value.decision,reason:value.reason }
      else throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
      const result=project(safe)
      return current()?result:project(unknown)
    } catch {
      if(!current())return project(unknown)
      throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
    }
  }
  /**
  * Request a code for the form's phone, bound to its observed member. Never return the code.
Delegate this operation to the exact trusted membership owner.
  * @param phone - target phone; values are never logged
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @returns - Promise<MembershipSmsResult>
  */
  @Remote
  async requestSms(phone: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipSmsResult> {
    const captured=this.captureOperation(operation,'requestSms',expectedMemberId)
    if (!captured && !/^1\d{10}$/.test(phone)) throw rejected('MEMBERSHIP_PHONE_INVALID')
    return this.invoke(async (owner)=>{const result=record(await (captured?owner.requestSms(phone,expectedMemberId,captured):owner.requestSms(phone,expectedMemberId)));if(result.sent!==true || typeof result.expiresAt!=='string' || !Number.isFinite(Date.parse(result.expiresAt)))throw rejected();return { sent:true,expiresAt:result.expiresAt }},captured)
  }
  /**
  * ROOT verifies and persists a login. This adapter receives no token or raw identity response.
Delegate this operation to the exact trusted membership owner.
  * @param phone - target phone; values are never logged
  * @param code - verification code
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @returns - completion after this operation settles
  */
  @Remote
  async login(phone: string, code: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void> {
    const captured=this.captureOperation(operation,'login',expectedMemberId)
    if (!captured && (!/^1\d{10}$/.test(phone)||!/^\d{6}$/.test(code)))throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    await this.invoke(owner=>captured?owner.login(phone,code,expectedMemberId,captured):owner.login(phone,code,expectedMemberId),captured)
  }
  /**
  * Password goes only to the trusted Host owner; no credential response crosses Remote.
Delegate this operation to the exact trusted membership owner.
  * @param phone - target phone; values are never logged
  * @param password - user-supplied password; never logged
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
  * @param rememberPassword - explicit password-retention choice
  * @returns - completion after this operation settles
  */
  @Remote
  async loginPassword(
    phone: string,
    password: string,
    expectedMemberId: string | null,
    operation?: MembershipOperationRef,
    acknowledgeUnconfirmedLogout?: boolean,
    rememberPassword?: boolean,
  ): Promise<void> {
    const captured=this.captureOperation(operation,'loginPassword',expectedMemberId)
    const raw=this.ctx.invocation?.request.args.acknowledgeUnconfirmedLogout
    if((rememberPassword!==undefined&&typeof rememberPassword!=='boolean')
      ||this.ctx.invocation&&this.ctx.invocation.request.args.rememberPassword!==rememberPassword)throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    if((acknowledgeUnconfirmedLogout!==undefined && typeof acknowledgeUnconfirmedLogout!=='boolean')
      || (this.ctx.invocation && (raw!==acknowledgeUnconfirmedLogout || (raw!==undefined && typeof raw!=='boolean')))
      || (acknowledgeUnconfirmedLogout===true && (!captured || expectedMemberId!==null)))throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    if(!captured && (typeof phone!=='string'||!/^1\d{10}$/.test(phone)||typeof password!=='string'||!password.length))throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    await this.invoke(async (owner)=>{
      if(typeof owner.loginPassword!=='function')throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE')
      if (acknowledgeUnconfirmedLogout === true && captured) {
        const display=safeDisplay(owner.getDisplay())
        if(display.priorLogoutRecoveryAvailable!==true || display.operationScope!==captured.scope)throw rejected('MEMBERSHIP_SESSION_CHANGED')
      }
      await owner.loginPassword(phone,password,expectedMemberId,captured,acknowledgeUnconfirmedLogout,rememberPassword)
    },captured)
  }
  /**
  * Execute loginSaved through the exact trusted membership owner.
  * @param accountId - saved-account identifier
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @param acknowledgeUnconfirmedLogout - explicit acknowledgement of the earlier unconfirmed logout
  * @returns - completion after this operation settles
  */
  @Remote
  async loginSaved(
    accountId: string,
    expectedMemberId: string | null,
    operation?: MembershipOperationRef,
    acknowledgeUnconfirmedLogout?: boolean,
  ): Promise<void> {
    const captured=this.captureOperation(operation,'loginSaved',expectedMemberId)
    if(typeof accountId!=='string'||(acknowledgeUnconfirmedLogout!==undefined&&typeof acknowledgeUnconfirmedLogout!=='boolean')
      ||this.ctx.invocation&&this.ctx.invocation.request.args.acknowledgeUnconfirmedLogout!==acknowledgeUnconfirmedLogout
      ||acknowledgeUnconfirmedLogout===true&&(!captured||expectedMemberId!==null))throw rejected('MEMBERSHIP_LOGIN_INPUT_INVALID')
    await this.invoke(async (owner)=>{
      if(typeof owner.loginSaved!=='function')throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE')
      if (acknowledgeUnconfirmedLogout === true && captured) {
        const display=safeDisplay(owner.getDisplay())
        if(display.priorLogoutRecoveryAvailable!==true||display.operationScope!==captured.scope)throw rejected('MEMBERSHIP_SESSION_CHANGED')
      }
      await owner.loginSaved(accountId,expectedMemberId,captured,acknowledgeUnconfirmedLogout)
    },captured)
  }
  /**
  * Execute forgetSavedAccount through the exact trusted membership owner.
  * @param accountId - saved-account identifier
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @returns - completion after this operation settles
  */
  @Remote
  async forgetSavedAccount(accountId: string, expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void> {
    const captured=this.captureOperation(operation,'forgetSavedAccount',expectedMemberId)
    await this.invoke(async (owner)=>{
      if(typeof owner.forgetSavedAccount!=='function')throw rejected('MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE')
      await owner.forgetSavedAccount(accountId,expectedMemberId,captured)
    },captured)
  }
  /**
  * Check the captured identity, wallet and account using read-only SDK requests.
Delegate this operation to the exact trusted membership owner.
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MembershipConnectionCheckResult>
  */
  @Remote
  async checkConnection(expectedMemberId: string, expectedRevision: number): Promise<MembershipConnectionCheckResult> {
    return this.read('checkConnection',expectedMemberId,expectedRevision,owner=>owner.checkConnection(expectedMemberId,expectedRevision))
  }
  /**
  * Explicitly attempt recovery for this identity; this receipt does not confirm settlement or an empty queue.
Delegate this operation to the exact trusted membership owner.
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MembershipUsageRecoveryResult>
  */
  @Remote
  async recoverUsage(expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageRecoveryResult> {
    return this.read('recoverUsage',expectedMemberId,expectedRevision,(owner)=>{
      if(typeof owner.recoverUsage!=='function')throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE')
      return owner.recoverUsage(expectedMemberId,expectedRevision)
    })
  }
  /**
  * Read the original local archive only; neither a new usage body nor a URL is accepted.
Delegate this operation to the exact trusted membership owner.
  * @param requestId - original request identity
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MembershipUsageReceiptResult>
  */
  @Remote
  async readUsageReceipt(requestId: string, expectedMemberId: string, expectedRevision: number): Promise<MembershipUsageReceiptResult> {
    this.captureUsageReceiptRequest('readUsageReceipt',requestId,expectedMemberId,expectedRevision)
    return this.read<MembershipUsageReceiptResult>('readUsageReceipt',expectedMemberId,expectedRevision,(owner)=>{
      if(typeof owner.readUsageReceipt!=='function')throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE')
      return owner.readUsageReceipt(requestId,expectedMemberId,expectedRevision)
    },value=>value.receipt.requestId===requestId)
  }
  /**
  * Explicitly replay only the finalized request's archived SHA; the SDK owns claim and dispatch.
Delegate this operation to the exact trusted membership owner.
  * @param requestId - original request identity
  * @param expectedBodySha - SHA-256 of the original finalized body
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MembershipUsageReplayResult>
  */
  @Remote
  async replayFinalizedUsage(
    requestId: string,
    expectedBodySha: string,
    expectedMemberId: string,
    expectedRevision: number,
  ): Promise<MembershipUsageReplayResult> {
    this.captureUsageReceiptRequest('replayFinalizedUsage',requestId,expectedMemberId,expectedRevision,expectedBodySha)
    return this.read<MembershipUsageReplayResult>('replayFinalizedUsage',expectedMemberId,expectedRevision,(owner)=>{
      if(typeof owner.replayFinalizedUsage!=='function')throw rejected('MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE')
      return owner.replayFinalizedUsage(requestId,expectedBodySha,expectedMemberId,expectedRevision)
    },value=>value.replay.requestId===requestId && value.replay.bodySha256===expectedBodySha)
  }
  /** Compare raw arguments before generated codecs can strip an extra payload or credential. */
  private captureUsageReceiptRequest(method: 'readUsageReceipt' | 'replayFinalizedUsage', requestId: string, expectedMemberId: string, expectedRevision: number, expectedBodySha?: string): void {
    if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      || (method==='replayFinalizedUsage' && (typeof expectedBodySha!=='string'||!/^[a-f0-9]{64}$/.test(expectedBodySha))))throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
    const invocation=this.ctx.invocation
    if(!invocation)return
    const expected=method==='readUsageReceipt'?{ requestId,expectedMemberId,expectedRevision }:{ requestId,expectedBodySha,expectedMemberId,expectedRevision }
    const raw=invocation.request.args
    if(invocation.service!=='membershipController'||invocation.request.namespace!=='membership'||invocation.request.method!==method
      || !isRecord(raw)||Object.keys(raw).length!==Object.keys(expected).length
      || Object.keys(raw).some(key=>!Object.hasOwn(expected,key)||raw[key]!==expected[key as keyof typeof expected]))throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
  }
  /**
  * Refresh only the member observed by the initiating renderer.
Delegate this operation to the exact trusted membership owner.
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @returns - completion after this operation settles
  */
  @Remote
  async refresh(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<void> {
    const captured=this.captureOperation(operation,'refresh',expectedMemberId)
    await this.invoke(owner=>captured?owner.refresh(expectedMemberId,captured):owner.refresh(expectedMemberId),captured)
  }
  /**
  * Preserve the distinction between local clearing and confirmed server revocation.
Delegate this operation to the exact trusted membership owner.
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param operation - caller-preserved operation reference
  * @returns - Promise<MembershipLogoutResult>
  */
  @Remote
  async logout(expectedMemberId: string | null, operation?: MembershipOperationRef): Promise<MembershipLogoutResult> {
    const captured=this.captureOperation(operation,'logout',expectedMemberId)
    return this.invoke(async (owner)=>{const v=record(await (captured?owner.logout(expectedMemberId,captured):owner.logout(expectedMemberId)));if(v.local!=='signed_out'||!['revoked','unconfirmed','not_requested'].includes(v.remote as string))throw rejected();return { local:'signed_out',remote:v.remote as MembershipLogoutResult['remote'] }},captured)
  }
  /**
  * Read a member-bound page; only the SDK chooses HTTP and normalizes filters.
Delegate this operation to the exact trusted membership owner.
  * @param filters - ledger filter selection
  * @param cursor - opaque continuation cursor
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MemberLedgerPageResult>
  */
  @Remote
  async ledgerPage(
    filters: MemberLedgerQuery,
    cursor: string | null,
    expectedMemberId: string,
    expectedRevision: number,
  ): Promise<MemberLedgerPageResult> {
    return this.read('ledgerPage',expectedMemberId,expectedRevision,owner=>owner.ledgerPage(filters,cursor===null?undefined:cursor,expectedMemberId,expectedRevision))
  }
  /**
  * Return the recorded request, usage source and pricing snapshot for this ledger entry.
Delegate this operation to the exact trusted membership owner.
  * @param id - requested detail identity
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MemberLedgerDetailResult>
  */
  @Remote
  async ledgerDetail(id: string, expectedMemberId: string, expectedRevision: number): Promise<MemberLedgerDetailResult> {
    return this.read('ledgerDetail',expectedMemberId,expectedRevision,owner=>owner.ledgerDetail(id,expectedMemberId,expectedRevision))
  }
  /**
  * Current open notification snapshot; no acknowledgement or inferred ledger link.
Delegate this operation to the exact trusted membership owner.
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MemberNotificationsResult>
  */
  @Remote
  async notifications(expectedMemberId: string, expectedRevision: number): Promise<MemberNotificationsResult> {
    return this.read('notifications',expectedMemberId,expectedRevision,owner=>owner.notifications(expectedMemberId,expectedRevision))
  }
  /**
  * Enumerate protected original main-call links without inferring a total.
Delegate this operation to the exact trusted membership owner.
  * @param query - exact read query
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MemberTurnRequestsResult>
  */
  @Remote
  async turnRequests(query: MemberTurnQuery, expectedMemberId: string, expectedRevision: number): Promise<MemberTurnRequestsResult> {
    const captured=this.turnQuery(query)
    return this.read('turnRequests',expectedMemberId,expectedRevision,owner=>owner.turnRequests(captured,expectedMemberId,expectedRevision),value=>this.sameTurn(value,captured))
  }
  /**
  * Keep the exact original request and cursor; existing detail reads take actual ledger IDs.
Delegate this operation to the exact trusted membership owner.
  * @param query - exact read query
  * @param requestId - original request identity
  * @param cursor - opaque continuation cursor
  * @param expectedMemberId - expected member identity, or null for a new member
  * @param expectedRevision - expected owner revision
  * @returns - Promise<MemberTurnRequestLedgerPageResult>
  */
  @Remote
  async turnRequestLedgerPage(
    query: MemberTurnQuery,
    requestId: string,
    cursor: string | null,
    expectedMemberId: string,
    expectedRevision: number,
  ): Promise<MemberTurnRequestLedgerPageResult> {
    const captured=this.turnQuery(query)
    if(typeof requestId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId))throw rejected('MEMBERSHIP_LEDGER_QUERY_INVALID')
    const canonical=requestId.toLowerCase()
    return this.read('turnRequestLedgerPage',expectedMemberId,expectedRevision,owner=>owner.turnRequestLedgerPage(captured,canonical,cursor===null?undefined:cursor,expectedMemberId,expectedRevision),value=>this.sameTurn(value,captured)&&value.requestId===canonical)
  }
  private turnQuery(query: unknown): MemberTurnQuery {
    if (!isRecord(query) || Object.keys(query).some(key=>key!=='sessionId'&&key!=='turnStartSeq')
      || typeof query.sessionId !== 'string' || !query.sessionId.trim() || query.sessionId.length > 200
      || typeof query.turnStartSeq !== 'number' || !Number.isSafeInteger(query.turnStartSeq) || query.turnStartSeq < 0) {
      throw rejected('MEMBERSHIP_LEDGER_QUERY_INVALID')
    }
    return Object.freeze({ sessionId:query.sessionId,turnStartSeq:query.turnStartSeq })
  }
  private sameTurn(value: MemberReadIdentity, query: MemberTurnQuery): boolean {
    if (!('query' in value) || !isRecord(value.query)) return false
    return value.query.sessionId === query.sessionId && value.query.turnStartSeq === query.turnStartSeq
  }
  private checkRead(memberId: string, revision: number): void {
    if(typeof memberId!=='string'||!memberId||memberId.length>200||!Number.isSafeInteger(revision)||revision<0)throw rejected('MEMBERSHIP_READ_SESSION_CHANGED')
    const display=this.getDisplay()
    if(display.status!=='authenticated'||!display.identity)throw rejected('MEMBERSHIP_LOGIN_REQUIRED')
    if(display.identity.memberId!==memberId||display.revision!==revision)throw rejected('MEMBERSHIP_READ_SESSION_CHANGED')
  }
  private async read<T extends MemberReadIdentity>(method: 'checkConnection' | 'recoverUsage' | 'readUsageReceipt' | 'replayFinalizedUsage' | 'ledgerPage' | 'ledgerDetail' | 'notifications' | 'turnRequests' | 'turnRequestLedgerPage', memberId: string, revision: number, call: (owner: MembershipSessionOwner)=>Promise<unknown>, matches?: (value: T)=>boolean): Promise<T> {
    let assertCurrent: (() => void) | undefined
    try {
      this.checkRead(memberId,revision)
      const owner=this.ctx.get('membershipSession');if(!owner)throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE')
      // Cordis returns a scoped proxy. Bind the original registration and value,
      // so replacing or withdrawing that owner invalidates both late outcomes.
      const registration=this.ctx.reflect._getImpl('membershipSession')
      if(!registration)throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE')
      const ownerValue: unknown=registration.value
      assertCurrent=()=>{
        if(this.ctx.reflect._getImpl('membershipSession')!==registration || registration.value!==ownerValue)throw rejected('MEMBERSHIP_READ_SESSION_CHANGED')
        try{this.checkRead(memberId,revision)}catch{throw rejected('MEMBERSHIP_READ_SESSION_CHANGED')}
      }
      assertCurrent()
      // An explicit command must have a strict outgoing codec before it can cause effects.
      if (method === 'recoverUsage' || method === 'readUsageReceipt' || method === 'replayFinalizedUsage') {
        const output = this.ctx.get('typert')?.local.get(`membership/${method}`)?.result
        if (!output || output.mode !== 'strict') throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
      }
      const result=await call(owner)
      assertCurrent()
      if(!result||typeof result!=='object'||!('memberId' in result)||!('revision' in result)||result.memberId!==memberId||result.revision!==revision)throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
      // Gateway deliberately skips output decoding. Project through its official generated codec here, before JSON serialization.
      const codec=this.ctx.get('typert')?.local.get(`membership/${method}`)?.result
      if(!codec||codec.mode!=='strict')throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')
      try{const value=codec.create().parse(result) as T;if(matches&&!matches(value))throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID');return value}catch{throw rejected('MEMBERSHIP_READ_CONTRACT_INVALID')}
    } catch(error) {
      // Never present an old owner's failure as the current account's error.
      assertCurrent?.()
      let code=failureCode(error)
      // Keep receipt internals out of the existing client error/translation contract.
      if(method==='readUsageReceipt'||method==='replayFinalizedUsage') {
        if(code==='MEMBERSHIP_USAGE_RECEIPT_UNAVAILABLE')code='MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE'
        else if(code==='MEMBERSHIP_USAGE_RECEIPT_QUERY_INVALID'||code==='MEMBERSHIP_USAGE_RECEIPT_CONTRACT_INVALID')code='MEMBERSHIP_READ_CONTRACT_INVALID'
      }
      const reason=readFailures.find(item=>item===code)
      throw rejected(reason??(method==='recoverUsage'||method==='replayFinalizedUsage'?'MEMBERSHIP_USAGE_RECOVERY_FAILED':'MEMBERSHIP_READ_FAILED'))
    }
  }
  private async invoke<T>(call: (owner: import('./types.ts').MembershipSessionOwner)=>Promise<T>, operation?: MembershipOperationRef): Promise<T> {
    const owner=this.ctx.get('membershipSession');if(!owner || (operation && typeof owner.getOperation!=='function'))throw rejected('MEMBERSHIP_CREDENTIALS_UNAVAILABLE')
    try { return await call(owner) } catch (error) {
      const code = failureCode(error)
      throw rejected(failures.find(item=>item===code))
    }
  }
}
export default MembershipController
