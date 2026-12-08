/** Native read-only ledger, detail and notification views over generated safe DTOs. */
import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { MemberLedgerQuery } from '../types.ts'
import type { MemberReadState, MemberReadView } from './member-reads.ts'
import type { MemberSurfaceProps } from './membership.ts'
type T = PropsLocale<'membership'>['t']
type Actions = MemberSurfaceProps['readActions']
const types = ['all','topup','manual_topup','realtime_debit','freeze','freeze_release','official_reconciliation_charge','official_reconciliation_refund','refund','void','other'] as const
const time = (value: string | null) => value === null ? '—' : new Intl.DateTimeFormat('zh-CN',{ timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false }).format(new Date(value))
function money(value: string | null, t: T): string { return value===null?t('member.unknown'):`¥${value}` }
function ReadState({ state,t }:{ state:MemberReadState;t:T }) {
  if(state.status==='loading')return <p role="status">{t('member.readLoading')}</p>
  if(state.status==='error')return <p role="alert">{t(state.error?`member.error.${state.error}`:'member.error.MEMBERSHIP_READ_FAILED')}{state.localFailure&&<><br/>{t(`member.readFailure.${state.localFailure}`)}</>}</p>
  if(state.status==='unavailable')return <p className="empty-state">{t('member.readUnavailable')}</p>
  return null
}
/** Money movement and usage charge are deliberately separate columns. */
export function LedgerRows({ state,onSelect,t }:{ state:MemberReadView['ledger'];onSelect:(id:string)=>void;t:T }) {
  return <><ReadState state={state} t={t}/><div className="member-ledger-table"><table><thead><tr>{['taskService','beijingTime','movement','charge','status'].map(key=><th key={key}>{t(`member.${key}` as Parameters<T>[0])}</th>)}</tr></thead><tbody>
    {state.items.map((item,index)=><tr key={`${item.id}:${index}`}><td><button type="button" onClick={()=>{ onSelect(item.id) }}>{item.description}</button><small>{t(`member.ledgerType.${item.type}`)}</small>{item.associationStatus==='conflict'&&<p>{t('member.associationConflict')}</p>}</td><td>{time(item.occurredAt)}</td><td><span>{money(item.amountCny,t)}</span><small>{t(`member.direction.${item.direction}`)}</small></td><td>{item.settlementStatus==='finalized'?money(item.chargedCny,t):t(`member.settlement.${item.settlementStatus}`)}</td><td>{t(item.status==='completed'?'member.entryCompleted':'member.entryPending')}</td></tr>)}
    {state.status==='ready'&&state.items.length===0&&<tr><td colSpan={5} className="empty-state">{t('member.noRecords')}</td></tr>}
  </tbody></table></div></>
}
/** Apply filters as one query; subsequent pages use the server's normalized filters. */
export function MemberLedgerRead({ state,actions,t }:{ state:MemberReadView['ledger'];actions:Actions;t:T }) {
  const [filters,setFilters]=useState<MemberLedgerQuery>({})
  useEffect(()=>{if(state.filters)setFilters(state.filters)},[state.filters])
  const loading=state.status==='loading'||state.loadingMore,disabled=state.status==='unavailable'
  return <section className="member-ledger-panel"><div className="section-head"><div><h2>{t('member.balanceDetails')}</h2><p className="muted">{t('member.ledgerRange')}</p></div><button disabled={disabled||loading} type="button" onClick={()=>void actions.loadLedger()}>{t('member.readRefresh')}</button></div>
    <form className="member-ledger-filters" onSubmit={(event)=>{event.preventDefault();void actions.loadLedger(filters)}}>
      <label>{t('member.startDate')}<input type="date" disabled={disabled||loading} value={filters.from??''} onChange={(event)=>{ setFilters((current)=>{const next={ ...current };if(event.target.value)next.from=event.target.value;else delete next.from;return next}) }}/></label>
      <label>{t('member.endDate')}<input type="date" disabled={disabled||loading} value={filters.to??''} onChange={(event)=>{ setFilters((current)=>{const next={ ...current };if(event.target.value)next.to=event.target.value;else delete next.to;return next}) }}/></label>
      <label>{t('member.type')}<select disabled={disabled||loading} value={filters.type??'all'} onChange={(event)=>{ setFilters({ ...filters,type:event.target.value as NonNullable<MemberLedgerQuery['type']> }) }}>{types.map(type=><option key={type} value={type}>{t(`member.ledgerType.${type}`)}</option>)}</select></label>
      <label>{t('member.status')}<select disabled={disabled||loading} value={filters.status??'all'} onChange={(event)=>{ setFilters({ ...filters,status:event.target.value as NonNullable<MemberLedgerQuery['status']> }) }}><option value="all">{t('member.allStatus')}</option><option value="completed">{t('member.entryCompleted')}</option><option value="pending">{t('member.entryPending')}</option></select></label>
      <button type="submit" disabled={disabled||loading}>{t('member.applyFilters')}</button>
    </form><LedgerRows state={state} onSelect={id=>void actions.selectDetail(id)} t={t}/><button type="button" disabled={disabled||loading||!state.hasMore||!state.nextCursor} onClick={()=>void actions.nextPage()}>{state.loadingMore?t('member.readLoading'):t('member.loadMore')}</button><p className="field-hint">{t('member.pageSnapshotNote')}</p>
  </section>
}
function Fields({ rows,t }:{ rows:readonly (readonly [string,string|number|null|undefined])[];t:T }) {
  return <dl className="member-account-details">{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd style={{ overflowWrap:'anywhere' }}>{value===null||value===undefined?t('member.unknown'):value}</dd></div>)}</dl>
}
function usageSource(source: string, t: T): string {
  return source === 'usage_event' || source === 'trusted_receipt' ? t(`member.usageSource.${source}`) : source
}
/** Render original evidence fields without calculating a fee or inferring a missing source. */
export function MemberLedgerDetailRead({ state,actions,t }:{ state:MemberReadView['detail'];actions:Actions;t:T }) {
  const id = state.id
  if (!id) return null
  const d=state.value,r=d?.request,u=d?.usage,p=d?.pricing,c=d?.reconciliation
  return <section className="member-recent-card" aria-label={t('member.ledgerDetail')}><div className="section-head"><h2>{t('member.ledgerDetail')}</h2><button type="button" onClick={()=>{ actions.closeDetail() }}>{t('member.closeDetail')}</button></div><ReadState state={state} t={t}/>{state.status==='error'&&<button type="button" onClick={()=>void actions.selectDetail(id)}>{t('member.detailRetry')}</button>}{d&&<>
    <Fields t={t} rows={[[t('member.reference'),d.item.id],[t('member.description'),d.item.description],[t('member.movement'),money(d.item.amountCny,t)],[t('member.charge'),d.item.settlementStatus==='finalized'?money(d.item.chargedCny,t):t(`member.settlement.${d.item.settlementStatus}`)],[t('member.afterBalance'),money(d.item.balanceAfterCny,t)],[t('member.referenceNo'),d.item.referenceNo],[t('member.association'),t(`member.association.${d.item.associationStatus}`)]]}/>
    <h3>{t('member.requestEvidence')}</h3><Fields t={t} rows={[[t('member.authorizationId'),r?.authorizationId??d.item.authorizationId],[t('member.authorizationRequestId'),r?.requestId],[t('member.parentTask'),t('member.notRecorded')],[t('member.model'),r?.model],[t('member.provider'),r?.provider],[t('member.usageAuthority'),r?.usageAuthority],[t('member.status'),r?.status],[t('member.createdAt'),r?time(r.createdAt):null],[t('member.sendingAt'),r?time(r.sendingAt):null],[t('member.usageReceivedAt'),r?time(r.usageReceivedAt):null],[t('member.settledAt'),r?time(r.settledAt):null],[t('member.expiresAt'),r?time(r.expiresAt):null]]}/>
    <h3>{t('member.usageEvidence')}</h3>{!u?<p>{t(d.usageUnavailableReason==='invalid_receipt'?'member.invalidReceipt':'member.notRecorded')}</p>:<Fields t={t} rows={[[t('member.source'),usageSource(u.source,t)],[t('member.usageEventId'),u.eventId],[t('member.usageRequestId'),u.requestId],[t('member.promptTokens'),u.counters.prompt_tokens],[t('member.completionTokens'),u.counters.completion_tokens],[t('member.cacheHitTokens'),u.counters.prompt_cache_hit_tokens],[t('member.cacheMissTokens'),u.counters.prompt_cache_miss_tokens],[t('member.beijingTime'),time(u.occurredAt)],[t('member.status'),t(`member.settlement.${u.settlementStatus}`)],[t('member.reason'),u.reason]]}/>}
    <h3>{t('member.storedPricing')}</h3>{!p?<p>{t(d.item.associationStatus==='conflict'?'member.associationConflict':'member.notRecorded')}</p>:<><p>{t('member.pricingSnapshotSource')}</p><Fields t={t} rows={[[t('member.pricingVersion'),p.pricingVersion],[t('member.multiplier'),p.multiplier],[t('member.currency'),p.currency],[t('member.unit'),p.unit],[t('member.snapshotHash'),p.snapshotHash],[t('member.beijingTime'),time(p.pricingAt)],[t('member.inputHitRate'),p.rates.inputCacheHitNanoyuanPerMillion],[t('member.inputMissRate'),p.rates.inputCacheMissNanoyuanPerMillion],[t('member.outputRate'),p.rates.outputNanoyuanPerMillion]]}/></>}
    <h3>{t('member.reconciliation')}</h3>{!c?<p>{t('member.notRecorded')}</p>:<><p>{t('member.cumulativeReconciliation')}</p><Fields t={t} rows={[[t('member.reference'),c.id],[t('member.usageDate'),c.usageDate],[t('member.status'),c.currentStatus]]}/></>}
  </>}</section>
}
/** Current server notifications only, without history/ack or fabricated ledger navigation. */
export function MemberNotifications({ state,actions,t }:{ state:MemberReadView['notifications'];actions:Actions;t:T }) {
  return <section className="member-messages"><div className="section-head"><h2>{t('member.messages')}</h2><button type="button" disabled={state.status==='loading'||state.status==='unavailable'} onClick={()=>void actions.loadNotifications()}>{t('member.readRefresh')}</button></div><p className="field-hint">{t('member.openNotificationsNote')}</p><ReadState state={state} t={t}/>
    {state.status==='ready'&&state.value?.notifications.length===0&&<p className="empty-state">{t('member.noMessages')}</p>}
    {state.value?.notifications.map(item=><article key={item.id}><strong>{item.payload.message}</strong><small>{time(item.createdAt)}</small><Fields t={t} rows={[[t('member.reason'),item.payload.reason],[t('member.model'),item.payload.model],[t('member.availableAtStop'),item.payload.availableCnyAtStop===undefined?null:money(item.payload.availableCnyAtStop,t)],[t('member.requiredAmount'),item.payload.requiredCny===undefined?null:money(item.payload.requiredCny,t)],[t('member.availableAtRequest'),item.payload.availableCnyAtRequest===undefined?null:money(item.payload.availableCnyAtRequest,t)]]}/></article>)}
  </section>
}
