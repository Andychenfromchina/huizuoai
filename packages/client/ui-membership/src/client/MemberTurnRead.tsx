/** Known main and directly owned auxiliary requests inside the existing ledger page, without aggregation. */
import type { MemberSurfaceProps } from './membership.ts'
import type { MemberReadView } from './member-reads.ts'
import { LedgerRows } from './MemberLedgerRead.tsx'
type Props = { state: MemberReadView['turn']; actions: MemberSurfaceProps['readActions']; t: MemberSurfaceProps['t'] }
/** Every original ledger row remains separately selectable by its real ID. */
export function MemberTurnRead({state,actions,t}: Props) {
  const ledger=state.ledger
  // Public types identify charges; raw kinds and debit direction also describe reservation movements.
  const debitCount=ledger.items.filter(item=>item.type==='realtime_debit'||item.type==='official_reconciliation_charge').length
  return <section className="member-ledger-panel" aria-label={t('member.turnRequests')}>
    <div className="section-head"><h2>{t('member.turnRequests')}</h2><button type="button" disabled={state.status==='loading'||state.status==='unavailable'} onClick={()=>void actions.refreshTurn()}>{t('member.readRefresh')}</button><button type="button" onClick={()=>actions.closeTurn()}>{t('member.allLedger')}</button></div>
    <p className="field-hint">{t(state.coverage==='known_main_compaction_auto_review_one_shot_and_web_search_requests_only'?'member.turnCoverageWithWebSearch':state.coverage==='known_main_compaction_auto_review_and_one_shot_requests_only'?'member.turnCoverageWithOneShot':'member.turnCoverage')}</p>
    {state.status==='loading'&&<p role="status">{t('member.readLoading')}</p>}
    {state.status==='error'&&<p role="alert">{t(state.error?`member.error.${state.error}`:'member.error.MEMBERSHIP_READ_FAILED')}</p>}
    {state.status==='ready'&&state.attempts.length===0&&<p>{t('member.noLinkedRequests')}</p>}
    {state.status==='ready'&&<ul>{state.attempts.map(attempt=><li key={attempt.requestId}><button type="button" aria-pressed={state.requestId===attempt.requestId} onClick={()=>void actions.loadTurnRequest(attempt.requestId)}>{t(`member.callKind.${attempt.callKind}`)} · {t('member.viewRequestLedger')} · {attempt.requestId}</button><p>{attempt.directUsage?.receipt
      ? <>{t('member.directUsage.finalized')} · ¥{attempt.directUsage.receipt.chargedCny}</>
      : t(attempt.directUsage?.lifecycle==='usage_received'?'member.directUsage.received':attempt.directUsage?.lifecycle==='sending'?'member.directUsage.sending':'member.directUsage.unknown')}</p></li>)}</ul>}
    {state.requestId&&<><p>{t('member.requestRowsNote')}</p><LedgerRows state={ledger} onSelect={id=>void actions.selectDetail(id)} t={t}/>
      {ledger.status==='ready'&&<p>{t(ledger.hasMore?'member.requestRowsPartial':debitCount===0?'member.requestDebitMissing':debitCount>1?'member.requestDebitAmbiguous':'member.requestRowsCurrent')}</p>}
      <button type="button" disabled={ledger.status==='loading'||ledger.loadingMore||!ledger.hasMore||!ledger.nextCursor} onClick={()=>void actions.nextTurnPage()}>{ledger.loadingMore?t('member.readLoading'):t('member.loadMore')}</button>
    </>}
  </section>
}
