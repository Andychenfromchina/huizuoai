/** Native account popup and five-page member surface, retaining the chat workspace. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, useAnchoredPosition, IconChevronUpOutlineRegular, IconChevronRightOutlineRegular, IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { HuizuoLogo } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type { MemberAccountProps, MemberPage } from './membership.ts'
import css from './MemberAccount.module.css'


/** Reset private interaction state on an authoritative member change.
 * @param props - Safe display fields and callbacks.
 * @returns Account controls isolated to one identity.
 */
export function MemberAccount(props: MemberAccountProps) {
  const session = props.useMembership(state => state)
  return <><AccountBody key={session.display.identity?.memberId ?? 'unavailable'} {...props} display={session.display} status={session.display.status} /><span className={css.statusNote} role="status">{session.logout?.remote === 'unconfirmed' ? props.t('member.logoutUnconfirmed') : session.error ? props.t(`member.error.${session.error}`) : ''}</span></>
}

function AccountBody({ wide, display, memberActions, useStore, actions, renderNativeActions, t, openPanel, openBusinessPanel }: MemberAccountProps & { display: import('./membership.ts').MemberDisplay; status: import('../types.ts').MembershipStatus }) {
  const { identity, availableCny } = display
  const phoneSuffix = identity?.maskedPhone.match(/^\d{3}\*{4}(\d{4})$/)?.[1]
  const view = useStore(state => state)
  const owner = identity?.memberId ?? null
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const alive = useRef(true)
  const locked = useRef(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const previousPage = useRef(view.page)
  useLayoutEffect(() => {
    if (previousPage.current && !view.page) trigger.current?.focus()
    previousPage.current = view.page
  }, [view.page])
  const position = useAnchoredPosition({ open, anchorRef: trigger, panelRef: popup, side: 'top', gap: 8, margin: 12 })
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useLayoutEffect(() => { if (view.owner !== owner) actions.close() }, [owner, view.owner, actions])
  useLayoutEffect(() => {
    if (!open) return
    popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: PointerEvent) => {
      if (!popup.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); trigger.current?.focus() }
    }
    document.addEventListener('pointerdown', outside)
    popup.current?.addEventListener('keydown', escape)
    const panel = popup.current
    return () => { document.removeEventListener('pointerdown', outside); panel?.removeEventListener('keydown', escape) }
  }, [open])


  function navigate(next: MemberPage) {
    if (!openPanel(next)) return
    setOpen(false); setError(false)
  }
  async function logout() {
    const action = memberActions.logout
    if (!identity || !action || locked.current) return
    locked.current = true; setBusy(true); setError(false)
    try {
      await action(identity.memberId)
      if (alive.current) { setOpen(false); actions.close() }
    } catch {
      if (alive.current) setError(true)
    } finally {
      if (alive.current) { locked.current = false; setBusy(false) }
    }
  }
  return <>
    <button ref={trigger} type="button" className={css.trigger} aria-label={t('member.accountMenu')} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <HuizuoLogo size={24} />
      {wide && <><span className={css.triggerLabel}>{phoneSuffix ?? t('member.accountBrand')}</span><IconChevronUpOutlineRegular /></>}
    </button>
    {createPortal(<MenuSurface ref={popup} className={`${css.popup} ${!open ? css.popupClosed : ''}`} style={{ ...position, visibility: open ? 'visible' : 'hidden' }} role={open ? 'group' : undefined} aria-label={open ? t('member.menuTitle') : undefined}
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node) && event.relatedTarget !== trigger.current) setOpen(false) }}>
      <div className={css.identity}><HuizuoLogo size={24} /><span>{identity?.maskedPhone ?? t('member.unknownIdentity')}</span></div>
      <div className={css.balanceRow}>
        <button type="button" className={css.row} onClick={() => navigate('overview')}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 6V4l14-2v4M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><path d="M21 11h-5a2 2 0 0 0 0 4h5"/></svg>
          <span className={css.label}>{t('member.balanceAndLedger')}</span><strong className={css.amount}>{identity && availableCny !== null ? `¥${availableCny}` : t('member.unavailable')}</strong><IconChevronRightOutlineRegular />
        </button>
      </div>
      <div className={css.nativeActions} aria-label={t('member.nativeActions')} onClick={() => setOpen(false)}>
        {renderNativeActions(open)}
      </div>
      {(['video', 'characters', 'video-cards'] as const).map(id => <button key={id} type="button" className={css.row} onClick={() => {
        if (openBusinessPanel(id)) { setOpen(false); setError(false) }
      }}>
        <BusinessIcon id={id} /><span className={css.label}>{t(`member.business.${id}`)}</span><IconChevronRightOutlineRegular />
      </button>)}
      {identity && <div className={css.logoutRow}><button type="button" className={css.row} disabled={!memberActions.logout || busy} aria-busy={busy} onClick={() => void logout()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M10 4H4v16h6m4-13 5 5-5 5m-6-5h13"/></svg><span>{t('member.logout')}</span>
      </button></div>}
      {error && <p role="alert">{t('member.failed')}</p>}
    </MenuSurface>, document.body)}

  </>
}

function BusinessIcon({ id }: { id: 'video' | 'characters' | 'video-cards' }) {
  if (id === 'characters') return <IconUserOutlineRegular />
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    {id === 'video' ? <><circle cx="6" cy="18" r="3" /><circle cx="18" cy="18" r="3" /><path d="m4 3 12 12M20 3 8 15" /></>
      : <><rect x="3" y="6" width="18" height="15" rx="2" /><path d="M6 3h12m-8 8 6 3-6 3Z" /></>}
  </svg>
}
