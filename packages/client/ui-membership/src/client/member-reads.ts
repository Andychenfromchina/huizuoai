/** Transient Remote read projections; no account authority, persistence or HTTP. */
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@deepseek-ai/dsh-api-remotes/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { MemberLedgerQuery, NormalizedMemberLedgerQuery, MemberLedgerItem, MemberLedgerDetail, MemberNotificationSnapshot, MembershipFailureReason, MemberReadIdentity, MemberTurnQuery, MemberTurnRequestsResult } from '../types.ts'
import type { MembershipSessionDisplay } from './session-display.ts'
import { resolveTurnSelection, type MemberTurnFocus, type SelectionSource, type TurnSelection } from './turn-request-focus.ts'

/** Availability and progress of a single membership view read. */
export type ReadStatus = 'unavailable' | 'idle' | 'loading' | 'ready' | 'error'
type LocalReadFailure = 'wait_timeout' | 'call_failed'
/** Status and optional remote or local failure for a read. */
export interface MemberReadState { status: ReadStatus; error: MembershipFailureReason | null; localFailure?: LocalReadFailure | undefined }
/** Loaded ledger rows with their active filters and next-page cursor. */
export type LedgerReadState = MemberReadState & {
  items: MemberLedgerItem[]
  filters: NormalizedMemberLedgerQuery | null
  hasMore: boolean
  nextCursor: string | null
  loadingMore: boolean
}
/** Client snapshot of the member's ledger, turn detail, credits, and notifications. */
export interface MemberReadView {
  turn: MemberReadState & { coverage: MemberTurnRequestsResult['coverage'] | null; query: MemberTurnQuery | null; attempts: MemberTurnRequestsResult['attempts']; requestId: string | null; focus: MemberTurnFocus | null; selection: TurnSelection | null; ledger: LedgerReadState }
  ledger: LedgerReadState
  manualCredits: LedgerReadState
  recent: LedgerReadState
  detail: MemberReadState & { id: string | null; value: MemberLedgerDetail | null }
  notifications: MemberReadState & { value: MemberNotificationSnapshot | null }
}
/**
 * Initialize all member read projections with empty results.
 * @param status - Initial readiness state to use for all projections.
 * @returns An empty membership read view with the selected status.
 */
export function emptyMemberReads(status: ReadStatus = 'unavailable'): MemberReadView {
  const emptyLedger: LedgerReadState = { status, error:null, items:[], filters:null, hasMore:false, nextCursor:null, loadingMore:false }
  return {
    manualCredits: { ...emptyLedger },
    turn:{ status,error:null,coverage:null,query:null,attempts:[],requestId:null,focus:null,selection:null,
      ledger:{ status,error:null,items:[],filters:null,hasMore:false,nextCursor:null,loadingMore:false } },
    recent: { ...emptyLedger },
    ledger: { ...emptyLedger },
    detail:{ status,error:null,id:null,value:null },
    notifications:{ status,error:null,value:null },
  }
}
function validDirectUsage(value: unknown): boolean {
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const usage = value as Record<string, unknown>
  if (Object.keys(usage).length !== 3 || usage.source !== 'local_request'
    || ![null, 'sending', 'unknown', 'usage_received'].includes(usage.lifecycle as null | string)) return false
  if (usage.receipt === null) return true
  if (!usage.receipt || typeof usage.receipt !== 'object' || Array.isArray(usage.receipt)) return false
  const receipt = usage.receipt as Record<string, unknown>
  return Object.keys(receipt).length === 3 && receipt.settlementStatus === 'finalized'
    && typeof receipt.eventId === 'string' && /^[a-f0-9-]{36}$/i.test(receipt.eventId)
    && typeof receipt.chargedCny === 'string' && /^\d+(?:\.\d{1,9})?$/.test(receipt.chargedCny)
}
/** Preserve the Host's exact known-link coverage; unsupported kinds never become main calls. */
function validTurnCoverage(value: { coverage: unknown; attempts: unknown; totalCny: unknown }): boolean {
  const old = value.coverage === 'known_main_compaction_and_auto_review_requests_only'
  const oneShot = value.coverage === 'known_main_compaction_auto_review_and_one_shot_requests_only'
  const search = value.coverage === 'known_main_compaction_auto_review_one_shot_and_web_search_requests_only'
  if (!old && !oneShot && !search) return false
  if (!Array.isArray(value.attempts) || value.totalCny !== null) return false
  const attempts: readonly unknown[] = value.attempts
  const kinds = ['main', 'auto_review', ...(oneShot || search ? ['subagent_one_shot'] : []), ...(search ? ['web_search'] : [])]
  return attempts.every((attempt) => {
    if (!attempt || typeof attempt !== 'object') return false
    const row = attempt as Record<string, unknown>
    return validDirectUsage(row.directUsage) && (row.callKind === 'compaction'
      || typeof row.callKind === 'string' && kinds.includes(row.callKind) && row.compaction === null)
  })
}
/** One instance belongs to the root membership plugin and observes its verified session mirror. */
export class MemberReads {
  /** Observable snapshot of membership reads consumed by the panel. */
  readonly source = createSnapshotStore<MemberReadView>(emptyMemberReads())
  private epoch = 0
  private listIds = { ledger:0,recent:0,manualCredits:0 }
  private detailId = 0
  private noticeId = 0
  private turnId = 0
  private requestPageId = 0
  private query: MemberLedgerQuery = {}
  private member: string | null = null
  private revision = -1
  private closed = false
  private blocked = false
  private readonly waits = new Set<() => void>()
  private readonly unsubscribe: () => void
  constructor(private readonly ctx: Context, private readonly session: MembershipSessionDisplay) {
    this.unsubscribe = session.source.subscribe(() => { this.sync() })
    this.sync()
  }
  private sync(): void {
    const display=this.session.source.getSnapshot().display
    const member=display.status==='authenticated'?display.identity?.memberId??null:null
    if(member===this.member && display.revision===this.revision)return
    this.member=member;this.revision=display.revision;this.blocked=false;this.query={}
    this.invalidate(member?'idle':'unavailable')
  }
  private invalidate(status: ReadStatus): void {
    for(const finish of this.waits)finish()
    this.epoch++
    this.listIds.ledger++
    this.listIds.recent++
    this.listIds.manualCredits++
    this.detailId++
    this.noticeId++
    this.turnId++
    this.requestPageId++
    this.source.set(emptyMemberReads(status))
  }
  private identity(): MemberReadIdentity | null {
    this.sync()
    return !this.closed&&!this.blocked&&this.member?{ memberId:this.member,revision:this.revision }:null
  }
  private current(epoch: number, identity: MemberReadIdentity): boolean {
    this.sync()
    return !this.closed&&!this.blocked&&epoch===this.epoch&&identity.memberId===this.member&&identity.revision===this.revision
  }
  /**
   * Loading is explicit on entry/refresh. Page switches do not recreate the identity authority.
   * @param page - Membership panel page that was opened.
   * @param entryId - Ledger entry selected for inspection.
   */
  enter(page: string, entryId: string | null): void {
    if(!this.identity())return
    if(page==='ledger'&&!this.source.getSnapshot().turn.query&&this.source.getSnapshot().ledger.status==='idle')void this.loadLedger()
    if(page==='topup' && this.source.getSnapshot().manualCredits.status!=='loading') void this.loadManualCredits()
    if(page==='overview'&&this.source.getSnapshot().recent.status!=='loading')void this.loadPage('recent',{},false)
    if(page==='overview'&&this.source.getSnapshot().notifications.status==='idle')void this.loadNotifications()
    if(page==='ledger'&&entryId&&entryId!==this.source.getSnapshot().detail.id)void this.selectDetail(entryId)
  }
  /**
   * Explicit tail/open/refresh only; the original selectors are never inferred from a tail sequence.
   * @param query - Turn to read, identified by conversation and starting sequence.
   * @param expected - Member identity and revision captured before opening the turn.
   * @param focus - Locating evidence carried by the failure card; it must match this member and turn.
   * @param explicit - True when the member just clicked the failure card, not a refresh.
   */
  async openTurn(query: MemberTurnQuery, expected: MemberReadIdentity, focus?: MemberTurnFocus | null, explicit = false): Promise<void> {
    const identity=this.identity()
    if(!identity||identity.memberId!==expected.memberId||identity.revision!==expected.revision)return
    const captured={ sessionId:query.sessionId,turnStartSeq:query.turnStartSeq }
    if (!captured.sessionId.trim() || captured.sessionId.length > 200
      || !Number.isSafeInteger(captured.turnStartSeq) || captured.turnStartSeq < 0) return
    // 定位凭据必须属于当前身份与当前轮步；旧修订或别的轮的凭据一律不采用。
    const capturedFocus = focus && focus.identityRevision === identity.revision
      && focus.sessionId === captured.sessionId && focus.turnStartSeq === captured.turnStartSeq ? focus : null
    // 刷新前先记住当前手选：刷新保留手选，再点错误卡回到故障号。
    const previous = this.source.getSnapshot().turn.selection
    this.closeTurn();const epoch=this.epoch,id=++this.turnId
    this.source.update((s)=>{s.turn={ ...emptyMemberReads('loading').turn,query:captured,focus:capturedFocus }})
    if(!this.current(epoch,identity)||id!==this.turnId)return
    const { result,localFailure }=await this.read(()=>this.ctx.remote.membership.turnRequests(captured,identity.memberId,identity.revision))
    if(!this.current(epoch,identity)||id!==this.turnId)return
    if(!result?.ok){await this.failed('turn',result,false,localFailure);return}
    if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision
      || !this.sameTurn(result.value.query, captured) || !validTurnCoverage(result.value)) {
      await this.failed('turn', null)
      return
    }
    // 8/8 首开选中故障原号；多义与缺失都不给默认项，禁止展示别笔费用。
    const selection = resolveTurnSelection({ candidates: result.value.attempts, focus: capturedFocus, explicit, previous })
    this.source.update((s)=>{s.turn={ ...s.turn,status:'ready',error:null,localFailure:undefined,coverage:result.value.coverage,attempts:result.value.attempts,selection,ledger:emptyMemberReads('idle').ledger }})
    if (selection.requestId !== null) await this.loadTurnRequest(selection.requestId, false, selection.source)
  }
  /** Refresh the selected turn for the currently observed member. */
  refreshTurn(): Promise<void> {
    const identity=this.identity(),turn=this.source.getSnapshot().turn
    return identity&&turn.query?this.openTurn(turn.query,identity,turn.focus,false):Promise.resolve()
  }
  /**
   * Closing/query replacement invalidates list, request pages and their selected detail.
   * @param query - Optional turn whose selection must still match before closing.
   */
  closeTurn(query?: MemberTurnQuery): void {
    const selected=this.source.getSnapshot().turn.query
    if(query&&(!selected||!this.sameTurn(query,selected)))return
    this.turnId++;this.requestPageId++;this.closeDetail()
    this.source.update((s)=>{s.turn=emptyMemberReads(this.member?'idle':'unavailable').turn})
  }
  private sameTurn(a: MemberTurnQuery,b: MemberTurnQuery): boolean {return a.sessionId===b.sessionId&&a.turnStartSeq===b.turnStartSeq}
  /**
   * Preserve every original row/page. Repeated charge observations are neither deduplicated nor summed.
   * @param requestId - Original request whose ledger entries should be read.
   * @param more - Whether to continue from the current cursor.
   * @param source - Why this request became the selected one.
   */
  async loadTurnRequest(requestId: string, more = false, source: SelectionSource = 'manual'): Promise<void> {
    const identity=this.identity(),turn=this.source.getSnapshot().turn
    if(!identity||turn.status!=='ready'||!turn.query||!turn.attempts.some(attempt=>attempt.requestId===requestId))return
    const previous=turn.ledger
    if(more&&(turn.requestId!==requestId||previous.loadingMore||previous.status==='loading'||!previous.hasMore||!previous.nextCursor))return
    this.closeDetail()
    const query={ ...turn.query },cursor=more?previous.nextCursor:null,epoch=this.epoch,turnId=this.turnId,id=++this.requestPageId
    this.source.update((s)=>{s.turn.requestId=requestId;s.turn.selection=Object.freeze({ requestId,source,candidates:s.turn.attempts.map(attempt=>attempt.requestId.toLowerCase()) });s.turn.ledger=more?{ ...previous,loadingMore:true,error:null,localFailure:undefined }:emptyMemberReads('loading').ledger})
    if(!this.current(epoch,identity)||turnId!==this.turnId||id!==this.requestPageId)return
    const { result,localFailure }=await this.read(
      ()=>this.ctx.remote.membership.turnRequestLedgerPage(query,requestId,cursor,identity.memberId,identity.revision),
    )
    if(!this.current(epoch,identity)||turnId!==this.turnId||id!==this.requestPageId)return
    if(!result?.ok){await this.failed('turn',result,true,localFailure);return}
    if(result.value.memberId!==identity.memberId||result.value.revision!==identity.revision||!this.sameTurn(result.value.query,query)||result.value.requestId!==requestId){await this.failed('turn',null,true);return}
    this.source.update((s)=>{s.turn.ledger={ status:'ready',error:null,filters:null,items:[...(more?previous.items:[]),...result.value.page.items],hasMore:result.value.page.hasMore,nextCursor:result.value.page.nextCursor,loadingMore:false }})
  }
  /** Load the next ledger page for the request selected within the turn. */
  nextTurnPage(): Promise<void> {
    const requestId=this.source.getSnapshot().turn.requestId
    return requestId?this.loadTurnRequest(requestId,true):Promise.resolve()
  }
  /**
   * Fixed query per page chain; normalized first-page filters are used on every next page.
   * @param filters - Filters to use when reading the ledger.
   * @param more - Whether to continue from the current cursor.
   */
  async loadLedger(filters: MemberLedgerQuery = this.query, more = false): Promise<void> {
    return this.loadPage('ledger',filters,more)
  }
  /**
   * Read the member's manual-credit history across ledger date filters.
   * @param more - Whether to continue from the current cursor.
   */
  loadManualCredits(more = false): Promise<void> {
    // The history spans the whole membership, independent of the ledger tab's date filters.
    return this.loadPage('manualCredits', { type: 'manual_topup', from: '1970-01-01' }, more)
  }
  private async loadPage(part: 'ledger' | 'recent' | 'manualCredits', filters: MemberLedgerQuery, more: boolean): Promise<void> {
    const identity=this.identity();if(!identity)return
    const previous=this.source.getSnapshot()[part]
    let query = filters
    if (more) {
      if (previous.loadingMore || previous.status === 'loading' || !previous.hasMore || !previous.nextCursor || !previous.filters) return
      query = previous.filters
    } else if (part === 'ledger') {
      this.query = { ...filters }
      this.closeDetail()
    }
    const cursor = more ? previous.nextCursor : null
    const epoch=this.epoch,id=++this.listIds[part]
    this.source.update((s)=>{s[part]=more?{ ...s[part],loadingMore:true,error:null,localFailure:undefined }:{ ...emptyMemberReads('loading').ledger }})
    if(!this.current(epoch,identity)||id!==this.listIds[part])return
    const { result,localFailure }=await this.read(
      ()=>this.ctx.remote.membership.ledgerPage(query,cursor,identity.memberId,identity.revision),
    )
    if(!this.current(epoch,identity)||id!==this.listIds[part])return
    if(!result?.ok){await this.failed(part,result,false,localFailure);return}
    if(result.value.memberId!==identity.memberId||result.value.revision!==identity.revision){await this.failed(part,null);return}
    if(part==='ledger')this.query={ ...result.value.filters }
    const seen=new Set(more?previous.items.map(item=>item.id):[])
    const items=more?[...previous.items]:[]
    for(const item of result.value.page.items)if(!seen.has(item.id)){seen.add(item.id);items.push(item)}
    this.source.update((s)=>{s[part]={ status:'ready',error:null,items,filters:result.value.filters,nextCursor:result.value.page.nextCursor,hasMore:result.value.page.hasMore,loadingMore:false }})
  }
  /** Continue the current ledger query using its cursor. */
  nextPage(): Promise<void> {return this.loadLedger(this.query,true)}
  /**
   * A newly selected ID invalidates old details immediately, even within the same member.
   * @param entryId - Ledger entry selected for inspection.
   */
  async selectDetail(entryId: string): Promise<void> {
    const identity=this.identity();if(!identity)return
    const epoch=this.epoch,id=++this.detailId
    this.source.update((s)=>{s.detail={ status:'loading',error:null,id:entryId,value:null }})
    if(!this.current(epoch,identity)||id!==this.detailId)return
    const { result,localFailure }=await this.read(()=>this.ctx.remote.membership.ledgerDetail(entryId,identity.memberId,identity.revision))
    if(!this.current(epoch,identity)||id!==this.detailId)return
    if(!result?.ok){await this.failed('detail',result,false,localFailure);return}
    if(result.value.memberId!==identity.memberId||result.value.revision!==identity.revision||result.value.detail.item.id!==entryId){await this.failed('detail',null);return}
    this.source.update((s)=>{s.detail={ status:'ready',error:null,id:entryId,value:result.value.detail }})
  }
  /** Clear the selected ledger entry and invalidate its outstanding detail read. */
  closeDetail(): void {this.detailId++;this.source.update((s)=>{s.detail={ status:this.member?'idle':'unavailable',error:null,id:null,value:null }})}
  /** Replace the mutable top-20 snapshot; never append a made-up notification history. */
  async loadNotifications(): Promise<void> {
    const identity=this.identity();if(!identity||this.source.getSnapshot().notifications.status==='loading')return
    const epoch=this.epoch,id=++this.noticeId
    this.source.update((s)=>{s.notifications={ status:'loading',error:null,value:null }})
    if(!this.current(epoch,identity)||id!==this.noticeId)return
    const { result,localFailure }=await this.read(()=>this.ctx.remote.membership.notifications(identity.memberId,identity.revision))
    if(!this.current(epoch,identity)||id!==this.noticeId)return
    if(!result?.ok){await this.failed('notifications',result,false,localFailure);return}
    if(result.value.memberId!==identity.memberId||result.value.revision!==identity.revision){await this.failed('notifications',null);return}
    this.source.update((s)=>{s.notifications={ status:'ready',error:null,value:result.value.snapshot }})
  }
  /** Bound UI waiting only; never retry or assert that a remote request was cancelled. */
  private read<T>(call: () => Promise<RemoteResult<T>>): Promise<{ result?: RemoteResult<T>; localFailure?: LocalReadFailure }> {
    return new Promise((resolve) => {
      const finish = (outcome: { result?: RemoteResult<T>; localFailure?: LocalReadFailure }) => {
        clearTimeout(timer)
        this.waits.delete(cancelWait)
        resolve(outcome)
      }
      const cancelWait = () => { finish({}) }
      const timer = setTimeout(() => { finish({ localFailure: 'wait_timeout' }) }, 15_000)
      this.waits.add(cancelWait)
      // Keep only the locally observed phase, never the exception or transport text.
      const callFailed = () => { finish({ localFailure: 'call_failed' }) }
      try {
        void call().then((result) => { finish({ result }) }, callFailed)
      } catch {
        callFailed()
      }
    })
  }
  private async failed(
    part: keyof MemberReadView,
    result: Extract<RemoteResult<unknown>,{ ok:false }> | null | undefined,
    requestPage = false,
    localFailure?: LocalReadFailure,
  ): Promise<void> {
    const reason: MembershipFailureReason=result===undefined?'MEMBERSHIP_READ_FAILED':result===null?'MEMBERSHIP_READ_CONTRACT_INVALID':result.error.code==='membership/rejected'?result.error.details.reason:'MEMBERSHIP_READ_FAILED'
    if(['MEMBERSHIP_LOGIN_REQUIRED','MEMBERSHIP_SESSION_CHANGED','MEMBERSHIP_READ_SESSION_CHANGED','MEMBERSHIP_READ_ABORTED','MEMBERSHIP_CREDENTIALS_UNAVAILABLE'].includes(reason)) {
      this.invalidate('unavailable');this.blocked=true
      this.source.update((state) => {
        for (const key of Object.keys(state) as (keyof MemberReadView)[]) {
          state[key].status = 'error'
          state[key].error = reason
        }
      })
      const epoch=this.epoch
      await this.session.load()
      if(epoch===this.epoch)this.blocked=false
      return
    }
    this.source.update((s)=>{if(requestPage){s.turn.ledger.status='error';s.turn.ledger.error=reason;s.turn.ledger.localFailure=localFailure;s.turn.ledger.loadingMore=false}else{s[part].status='error';s[part].error=reason;s[part].localFailure=localFailure;if(part==='ledger'||part==='recent'||part==='manualCredits')s[part].loadingMore=false}})
  }
  /** Unsubscribe the identity observer and invalidate pending member reads. */
  dispose(): void {this.closed=true;this.unsubscribe();this.invalidate('unavailable')}
}
