/** Portal r2 member page structure adapted to native main slots and locale-owned copy. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { HuizuoLogo } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemberSurfaceProps, MemberPage, MemberDisplay } from './membership.ts'
import { MemberSessionPanel, MemberSessionStatus } from './MemberSessionPanel.tsx'
import css from './MemberSurface.module.css'
import { LedgerRows, MemberLedgerRead, MemberLedgerDetailRead, MemberNotifications } from './MemberLedgerRead.tsx'
import { MemberTurnRead } from './MemberTurnRead.tsx'
import type { MemberReadView } from './member-reads.ts'

const pages: readonly MemberPage[] = ['overview', 'ledger', 'topup', 'account', 'help']
type PageCopy = PropsLocale<'membership'>['t']
function amount(value: string | null | undefined) { return value === null || value === undefined ? '—' : `¥${value}` }

/** Shared approved logo for the sidebar fallback and all membership entry states. */
export function MemberBrandMark({ size }: Pick<PropsRuntime<'sidebar.brand.mark'>, 'size'>) {
  return <HuizuoLogo size={size}/>
}
/** Brand copy in the existing sidebar seat. @param props - Localized copy. @returns Brand name. */
export function MemberBrandName({ t }: PropsLocale<'membership'>) { return <span className={css.brand}>{t('member.brand')}</span> }

/** Keep account-scoped form and selection state isolated. @param props - Safe display and view inputs. @returns Main surface. */
export function MemberSurface(props: MemberSurfaceProps) {
  const session = props.useMembership(state => state)
  return <MemberPages key={session.display.identity?.memberId ?? 'unavailable'} {...props} display={session.display} />
}
function MemberPages(
  { display, useStore, actions, closePanel, t, useMembership, memberActions, useMemberReads,
    readActions }: MemberSurfaceProps & { display: MemberDisplay },
) {
  const view = useStore(state => state)
  const owner = display.identity?.memberId ?? null
  const destination = view.owner === owner ? view.page : null
  const switching = !!owner && destination === 'switchAccount'
  const page = destination === 'switchAccount' ? 'account' : destination ?? 'overview'
  const routeCode = display.account?.nextAction === 'await_route' ? display.account.accessCode : undefined
  const nav = useRef<HTMLElement>(null)
  const reads = useMemberReads(state => state)
  const session = useMembership(state => state)
  useEffect(
    () => { readActions.enter(page, view.eventId) },
    [page, view.eventId, reads.turn.query, session.display.revision, session.display.status, readActions],
  )
  useLayoutEffect(() => { nav.current?.querySelector<HTMLButtonElement>('button')?.focus() }, [])
  useLayoutEffect(() => { if (view.owner !== owner) closePanel() }, [view.owner, owner, closePanel])
  const navigate = (next: MemberPage) => { readActions.closeTurn(); readActions.closeDetail(); actions.open(next, owner) }
  return <section className={css.surface} aria-label={t('member.center')} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); if (reads.detail.id) readActions.closeDetail(); else closePanel() } }}>
    <header className="member-tabs"><nav ref={nav} aria-label={t('member.navigation')}>{pages.map(id => <button type="button" key={id} aria-current={page === id ? 'page' : undefined} onClick={() => { navigate(id) }}>{t(`member.${id}`)}</button>)}</nav><button className="link-button" type="button" onClick={closePanel}>{t('member.back')}</button></header>
    {page === 'account' && (!owner || switching)
      ? <MemberSessionPanel key={destination} switching={switching} useMembership={useMembership} memberActions={memberActions} t={t}/>
      : <MemberSessionStatus useMembership={useMembership} memberActions={memberActions} t={t}/>}
    {routeCode && page !== 'help' && <button type="button" className="link-button" onClick={() => { navigate('help') }}>{t('member.routeHelp')}</button>}
    {page !== 'account' && session.display.status === 'signed_out' && <button type="button" className="link-button" onClick={() => { navigate('account') }}>{t('member.login')}</button>}
    {page === 'overview' && <MemberOverview display={display} navigate={navigate} reads={reads} readActions={readActions} t={t} />}
    {page === 'ledger' && session.usageRecoveryPending && <p role="status">{t('member.usageRecovery.pending')}</p>}
    {page === 'ledger' && (reads.turn.query ? <MemberTurnRead state={reads.turn} actions={readActions} t={t} /> : <MemberLedgerRead state={reads.ledger} actions={readActions} t={t} />)}
    {page === 'topup' && <div className="member-topup-layout">
      <MemberRechargeForm display={display} t={t} />
      <section className="member-recent-card">
        <h2>{t('member.topupHistory')}</h2>
        <h3>{t('member.orders')}</h3><p className="empty-state">{t('member.orderUnavailable')}</p>
        <div className="section-head"><h3>{t('member.manualHistory')}</h3>
          <button type="button" disabled={!owner || reads.manualCredits.status === 'loading' || reads.manualCredits.loadingMore}
            onClick={() => void readActions.loadManualCredits()}>{t('member.refreshCredits')}</button>
        </div>
        <LedgerRows state={reads.manualCredits} onSelect={id => void readActions.selectDetail(id)} t={t} />
        {reads.manualCredits.hasMore && <button type="button" disabled={reads.manualCredits.loadingMore}
          onClick={() => void readActions.loadManualCredits(true)}>{t('member.loadMore')}</button>}
      </section>
    </div>}
    {page === 'account' && <MemberAccountPage display={display} t={t} />}
    {page === 'help' && <MemberHelpPage routeCode={routeCode} t={t} />}
    <MemberLedgerDetailRead state={reads.detail} actions={readActions} t={t} />
  </section>
}

function MemberOverview({ display, navigate, reads, readActions, t }: { display: MemberDisplay; navigate: (page: MemberPage) => void; reads: MemberReadView; readActions: MemberSurfaceProps['readActions']; t: PageCopy }) {
  return <>
    <section className="member-welcome"><div className="member-avatar" aria-hidden="true"><svg width="42" height="42" viewBox="0 0 32 32" fill="currentColor"><circle cx="16" cy="10" r="6"/><path d="M5 29v-3a11 11 0 0 1 22 0v3Z"/></svg></div><div><p>{display.identity?.maskedPhone ?? t('member.memberAccount')}</p><div className="member-state-line"><span>{t(display.account ? `member.state.${display.account.effectiveStatus}` : 'member.statusUnknown')}</span><small>{t('member.billingPlanUnknown')}</small></div></div><button type="button" className="link-button" onClick={() => { navigate('help') }}>{t('member.billingRules')}</button></section>
    <div className="member-overview-columns"><div className="member-overview-primary">
      <section className="member-wallet-tiles" aria-label={t('member.walletOverview')}>
        <div className="member-wallet-available"><span>{t('member.available')}</span><strong>{amount(display.identity ? display.availableCny : null)}</strong><small>{t('member.availableNote')}</small><button type="button" onClick={() => { navigate('topup') }}>{t('member.goTopup')}</button></div>
        <div><span>{t('member.reserved')}</span><strong>{amount(display.account?.reservedCny)}</strong><small>{t('member.reservedNote')}</small></div>
        <div><span>{t('member.monthSettled')}</span><strong>{amount(null)}</strong><small>{t('member.monthNote')}</small></div>
        <div><span>{t('member.pendingFee')}</span><strong>{t('member.pendingUnknown')}</strong><small>{t('member.pendingNote')}</small></div>
      </section>
      <section className="member-recent-card"><div className="section-head"><h2>{t('member.recentLedger')}</h2><button type="button" className="link-button" onClick={() => { navigate('ledger') }}>{t('member.allLedger')}</button></div><LedgerRows state={reads.recent} onSelect={id => void readActions.selectDetail(id)} t={t} /><p className="field-hint">{t('member.reserveWarning')}</p></section>
      <section className="member-fee-note"><div className="section-head"><h2>{t('member.feeNote')}</h2><button type="button" className="link-button" onClick={() => { navigate('help') }}>{t('member.more')}</button></div><p>{t('member.feeExplanation')}</p><div className="member-reconciliation-grid">{['todayDebit','monthTopup','reconciliation','adjustment'].map(key => <span key={key}>{t(`member.${key}` as Parameters<PageCopy>[0])}<strong>—</strong></span>)}</div></section>
    </div><aside className="member-overview-secondary"><MemberRechargeForm display={display} t={t} /><MemberNotifications state={reads.notifications} actions={readActions} t={t} /></aside></div>
  </>
}
function MemberRechargeForm({ display, t }: { display: MemberDisplay; t: PageCopy }) {
  const account = display.identity ? display.account : undefined
  const reason = account && !account.canTopup ? account.topupReason : null
  const [amountCny, setAmount] = useState('100')
  const [custom, setCustom] = useState(false)
  return <section className="member-recharge-card"><h2>{t('member.accountTopup')}</h2><form onSubmit={(event) => { event.preventDefault() }}><label>{t('member.topupAmount')}</label><div className="member-amounts">{['50','100','300'].map(value => <button key={value} type="button" aria-pressed={!custom && amountCny === value} onClick={() => { setCustom(false); setAmount(value) }}>¥{value}</button>)}<button type="button" aria-pressed={custom} onClick={() => { setCustom(true) }}>{t('member.custom')}</button></div>{custom && <label>{t('member.customAmount')}<input inputMode="decimal" value={amountCny} onChange={(event) => { setAmount(event.target.value) }} /></label>}<label>{t('member.paymentMethod')}</label><div className="member-payment-method"><input type="radio" checked readOnly aria-label={t('member.alipay')} /><strong>{t('member.alipay')}</strong><span>{t('member.officialPayment')}</span></div><button type="submit" className="primary-button" disabled>{t('member.pay')} {amount(amountCny)}</button></form><p className="field-hint">{t('member.paymentUnavailable')}</p>{!account && <p>{t('member.topupEligibilityUnknown')}</p>}{account && !account.canTopup && <p>{t(reason === 'ACCOUNT_RESTRICTED' || reason === 'SERVICE_NOT_READY' || reason === 'PAYMENT_NOT_ENABLED' ? `member.topupReason.${reason}` : 'member.topupNotAllowed')}</p>}<small>{t('member.paymentNote')}</small></section>
}
function MemberAccountPage({ display, t }: { display: MemberDisplay; t: PageCopy }) {
  return <section className="member-topup-panel"><h2>{t('member.accountInfo')}</h2><dl className="member-account-details">{[['memberId',display.identity?.memberId || null],['phone',display.identity?.maskedPhone],['registered',null],['terms',null],['privacy',null],['device',null]].map(([key,value]) => <div key={key}><dt>{t(`member.${key}` as Parameters<PageCopy>[0])}</dt><dd>{value ?? t('member.unavailable')}</dd></div>)}</dl><hr/><h3>{t('member.changePassword')}</h3><p>{t('member.passwordNote')}</p><form className="member-password-form" onSubmit={(event) => { event.preventDefault() }}>{['currentPassword','newPassword','confirmPassword'].map(key => <label key={key}>{t(`member.${key}` as Parameters<PageCopy>[0])}<input type="password" autoComplete={key === 'currentPassword' ? 'current-password' : 'new-password'} disabled /></label>)}<button type="submit" className="primary-button" disabled>{t('member.savePassword')}</button></form></section>
}
function MemberHelpPage({ t, routeCode }: { t: PageCopy; routeCode: string | undefined }) {
  const topics = ['authorization','usage','reconciliationHelp','lowBalance','serviceAccess']
  if (!routeCode) topics.push('support')
  return <section className="member-topup-panel">
    <h2>{t('member.helpTitle')}</h2>
    {routeCode && <section><h3>{t('member.support')}</h3><p>{t('member.routeSupportText')}</p><code>{routeCode}</code></section>}
    {topics.map(key => <section key={key}><h3>{t(`member.${key}` as Parameters<PageCopy>[0])}</h3><p>{t(`member.${key}Text` as Parameters<PageCopy>[0])}</p></section>)}
    {!routeCode && <button type="button" className="quiet-button" disabled>{t('member.copyReference')}</button>}
  </section>
}
