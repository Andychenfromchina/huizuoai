/** Known main and directly owned auxiliary requests inside the existing ledger page, without aggregation. */
import type { MemberSurfaceProps } from './membership.ts'
import type { MemberReadView } from './member-reads.ts'
import { LedgerRows } from './MemberLedgerRead.tsx'
type Props = { state: MemberReadView['turn']; actions: MemberSurfaceProps['readActions']; t: MemberSurfaceProps['t'] }
/** Every original ledger row remains separately selectable by its real ID. */
export function MemberTurnRead({ state,actions,t }: Props) {
  const ledger=state.ledger
  // Public types identify charges; raw kinds and debit direction also describe reservation movements.
  const debits = ledger.items.filter(item => item.type === 'realtime_debit' || item.type === 'official_reconciliation_charge')
  const debitCount = debits.length
  const row = ledger.status === 'ready' && !ledger.error && !ledger.hasMore && debitCount === 1 ? debits[0] : undefined
  const settled = row && row.requestId === state.requestId && row.type === 'realtime_debit' && row.kind === 'usage_charge'
    && row.status === 'completed' && row.associationStatus === 'matched' && row.usageEventId
    && row.settlementStatus === 'finalized' && row.chargedCny !== null
    && ((row.direction === 'debit' && row.amountCny === '-' + row.chargedCny)
      || (row.direction === 'zero' && row.amountCny === '0' && row.chargedCny === '0'))
    ? row : undefined
  return <section className="member-ledger-panel" aria-label={t('member.turnRequests')}>
    <div className="section-head"><h2>{t('member.turnRequests')}</h2><button type="button" disabled={state.status==='loading'||state.status==='unavailable'} onClick={()=>void actions.refreshTurn()}>{t('member.readRefresh')}</button><button type="button" onClick={()=>{ actions.closeTurn() }}>{t('member.allLedger')}</button></div>
    <p className="field-hint">{t(state.coverage==='known_main_compaction_auto_review_one_shot_and_web_search_requests_only'?'member.turnCoverageWithWebSearch':state.coverage==='known_main_compaction_auto_review_and_one_shot_requests_only'?'member.turnCoverageWithOneShot':'member.turnCoverage')}</p>
    {state.status==='loading'&&<p role="status">{t('member.readLoading')}</p>}
    {state.status==='error'&&<p role="alert">{t(state.error?`member.error.${state.error}`:'member.error.MEMBERSHIP_READ_FAILED')}</p>}
    {state.status==='ready'&&state.attempts.length===0&&<p>{t('member.noLinkedRequests')}</p>}
    {state.status==='ready'&&state.attempts.length>0&&state.selection?.source==='none'&&<p role="status">{t('member.turnRequestsAmbiguous')}</p>}
    {state.status === 'ready' && <ul>{state.attempts.map((attempt) => {
      const selected = state.requestId === attempt.requestId
      const fee = attempt.directUsage?.receipt?.chargedCny ?? (selected ? settled?.chargedCny : null)
      const lifecycle = attempt.directUsage?.lifecycle
      const hint = !attempt.directUsage ? (selected && ledger.status === 'loading' ? 'member.readLoading'
        : selected ? 'member.proxySettlementUnconfirmed' : 'member.proxyViewBill')
        : lifecycle === 'usage_received' ? 'member.directUsage.received' : lifecycle === 'sending' ? 'member.directUsage.sending' : 'member.directUsage.unknown'
      const evidence = attempt.proxyEvidence
      return <li key={attempt.requestId}><button type="button" aria-pressed={selected} onClick={() => void actions.loadTurnRequest(attempt.requestId)}>
        {t(`member.callKind.${attempt.callKind}`)} · {t('member.viewRequestLedger')} · {attempt.requestId}</button>
      <p>{fee != null ? <>{t('member.directUsage.finalized')} · ¥{fee}</> : t(hint)}</p>
      {selected && evidence && <dl>
        {evidence.attemptId && <><dt>{t('member.attemptId')}</dt><dd>{evidence.attemptId}</dd></>}
        {evidence.adapterRequestId && <><dt>{t('member.adapterRequestId')}</dt><dd>{evidence.adapterRequestId}</dd></>}
        {evidence.status && <><dt>{t('member.status')}</dt><dd>{t(`member.requestState.${evidence.status}`)}</dd></>}
        {evidence.sendStage && <><dt>{t('member.sendStage')}</dt><dd>{t(`member.transport.${evidence.sendStage}`)}</dd></>}
        {evidence.textStage && <><dt>{t('member.textStage')}</dt><dd>{t(`member.transport.${evidence.textStage}`)}</dd></>}
        {evidence.firstTextAt && <><dt>{t('member.firstTextAt')}</dt><dd>{new Date(evidence.firstTextAt).toLocaleString()}</dd></>}
      </dl>}</li>
    })}</ul>}
    {state.requestId&&<><p>{t('member.requestRowsNote')}</p><LedgerRows state={ledger} onSelect={id=>void actions.selectDetail(id)} t={t}/>
      {ledger.status==='ready'&&<p>{t(ledger.hasMore?'member.requestRowsPartial':debitCount===0?'member.requestDebitMissing':debitCount>1?'member.requestDebitAmbiguous':'member.requestRowsCurrent')}</p>}
      <button type="button" disabled={ledger.status==='loading'||ledger.loadingMore||!ledger.hasMore||!ledger.nextCursor} onClick={()=>void actions.nextTurnPage()}>{ledger.loadingMore?t('member.readLoading'):t('member.loadMore')}</button>
    </>}
  </section>
}
