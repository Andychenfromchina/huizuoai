/** Native account popup and five-page member surface, retaining the chat workspace. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MenuSurface, useAnchoredPosition, IconChevronUpOutlineRegular, IconChevronRightOutlineRegular, IconUserOutlineRegular, HuizuoLogo } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemberAccountProps, MemberPage } from './membership.ts'
import css from './MemberAccount.module.css'


/** Reset private interaction state on an authoritative member change.
 * @param props - Safe display fields and callbacks.
 * @returns Account controls isolated to one identity.
 */
export function MemberAccount(props: MemberAccountProps) {
  const session = props.useMembership(state => state)
  const switchAvailable = session.display.status === 'authenticated'
    && !session.busy && !session.recovery && !session.observedIdentityChange
  return <>
    <AccountBody key={session.display.identity?.memberId ?? 'unavailable'} {...props}
      display={session.display} switchAvailable={switchAvailable} />
    <span className={css.statusNote} role="status">{session.logout?.remote === 'unconfirmed'
      ? props.t('member.logoutUnconfirmed') : session.error ? props.t(`member.error.${session.error}`) : ''}</span>
  </>
}

function AccountBody({ wide, display, switchAvailable, memberActions, useStore, actions, renderNativeActions, t, openPanel, openBusinessPanel, openAccountSwitch }: MemberAccountProps & { display: import('./membership.ts').MemberDisplay; switchAvailable: boolean }) {
  const { identity, availableCny } = display
  const phoneSuffix = identity?.maskedPhone.match(/^\d{3}\*{4}(\d{4})$/)?.[1]
  const view = useStore(state => state)
  const owner = identity?.memberId ?? null
  const [menu, setMenu] = useState<'closed' | 'open' | 'identity'>('closed')
  const open = menu !== 'closed'
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const alive = useRef(true)
  const locked = useRef(false)
  const phoneRowId = useId()
  const switchMenuId = useId()
  const phoneRow = useRef<HTMLButtonElement>(null)
  const flyout = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const previousPage = useRef(view.page)
  useLayoutEffect(() => {
    if (previousPage.current && !view.page) trigger.current?.focus()
    previousPage.current = view.page
  }, [view.page])
  const position = useAnchoredPosition({ open, anchorRef: trigger, panelRef: popup, side: 'top', gap: 8, margin: 12 })
  const switchPosition = useAnchoredPosition({ open: menu === 'identity', anchorRef: phoneRow, panelRef: flyout, side: 'right', gap: 4, margin: 12 })
  useLayoutEffect(() => {
    if (menu === 'identity') flyout.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [menu])
  function outsideMenu(target: EventTarget | null): boolean {
    return target instanceof Node && !popup.current?.contains(target)
      && !flyout.current?.contains(target) && !trigger.current?.contains(target)
  }
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useLayoutEffect(() => { if (view.owner !== owner) actions.close() }, [owner, view.owner, actions])
  useLayoutEffect(() => {
    if (!open) return
    popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: PointerEvent) => {
      if (outsideMenu(event.target)) setMenu('closed')
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); setMenu('closed'); trigger.current?.focus() }
      // The popup is portalled outside the drawer's modal layer; its Tab trap must not pull focus back into the column.
      if (event.key === 'Tab') event.stopPropagation()
    }
    document.addEventListener('pointerdown', outside)
    popup.current?.addEventListener('keydown', escape)
    const panel = popup.current
    return () => { document.removeEventListener('pointerdown', outside); panel?.removeEventListener('keydown', escape) }
  }, [open])


  function navigate(next: MemberPage) {
    if (!openPanel(next)) return
    setMenu('closed'); setError(false)
  }
  async function logout() {
    const action = memberActions.logout
    if (!identity || !action || locked.current) return
    locked.current = true; setBusy(true); setError(false)
    try {
      await action(identity.memberId)
      if (alive.current) { setMenu('closed'); actions.close() }
    } catch {
      if (alive.current) setError(true)
    } finally {
      if (alive.current) { locked.current = false; setBusy(false) }
    }
  }
  return <>
    <button ref={trigger} type="button" className={css.trigger} aria-label={t('member.accountMenu')} aria-expanded={open} onClick={() => { setMenu(open ? 'closed' : 'open') }}>
      <HuizuoLogo size={24} />
      {wide && <><span className={css.triggerLabel}>{phoneSuffix ?? t('member.accountBrand')}</span><IconChevronUpOutlineRegular /></>}
    </button>
    {createPortal(<MenuSurface ref={popup} className={`${css.popup} ${!open ? css.popupClosed : ''}`} style={{ ...position, visibility: open ? 'visible' : 'hidden' }} role={open ? 'group' : undefined} aria-label={open ? t('member.menuTitle') : undefined}
      onBlur={(event) => { if (outsideMenu(event.relatedTarget)) setMenu('closed') }}>
      {identity ? <button type="button" ref={phoneRow} id={phoneRowId} className={css.row} aria-haspopup="menu"
        aria-expanded={menu === 'identity'} aria-controls={menu === 'identity' ? switchMenuId : undefined}
        onKeyDown={(event) => { if (event.key === 'ArrowRight') { event.preventDefault(); setMenu('identity') } }}
        onClick={() => { setMenu(menu === 'identity' ? 'open' : 'identity') }}>
        <HuizuoLogo size={24} /><span className={css.label}>{identity.maskedPhone}</span>
        <IconChevronRightOutlineRegular />
      </button> : <div className={css.identity}><HuizuoLogo size={24} /><span>{t('member.unknownIdentity')}</span></div>}
      <div className={css.balanceRow}>
        <button type="button" className={css.row} onClick={() => { navigate('overview') }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M4 6V4l14-2v4M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z"/><path d="M21 11h-5a2 2 0 0 0 0 4h5"/></svg>
          <span className={css.label}>{t('member.balanceAndLedger')}</span><strong className={css.amount}>{identity && availableCny !== null ? `¥${availableCny}` : t('member.unavailable')}</strong><IconChevronRightOutlineRegular />
        </button>
      </div>
      <div className={css.nativeActions} aria-label={t('member.nativeActions')}>
        {renderNativeActions(open, () => { setMenu('closed'); trigger.current?.focus() })}
      </div>
      {(['video', 'characters', 'video-cards'] as const).map(id => <button key={id} type="button" className={css.row} onClick={() => {
        if (openBusinessPanel(id)) { setMenu('closed'); setError(false) }
      }}>
        <BusinessIcon id={id} /><span className={css.label}>{t(`member.business.${id}`)}</span><IconChevronRightOutlineRegular />
      </button>)}
      {identity && <div className={css.logoutRow}><button type="button" className={css.row} disabled={!memberActions.logout || busy} aria-busy={busy} onClick={() => void logout()}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M10 4H4v16h6m4-13 5 5-5 5m-6-5h13"/></svg><span>{t('member.logout')}</span>
      </button></div>}
      {error && <p role="alert">{t('member.failed')}</p>}
    </MenuSurface>, document.body)}
    {identity && menu === 'identity' && createPortal(
      <MenuSurface id={switchMenuId} ref={flyout} role="menu" aria-labelledby={phoneRowId}
        className={`${css.popup} ${css.switchMenu}`} style={switchPosition ?? {}}
        onBlur={(event) => { if (outsideMenu(event.relatedTarget)) setMenu('closed') }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'ArrowLeft') {
            event.preventDefault(); event.stopPropagation(); setMenu('open'); phoneRow.current?.focus()
          }
        }}>
        <button type="button" role="menuitem" className={css.row} disabled={!switchAvailable} onClick={() => {
          if (openAccountSwitch(identity.memberId)) setMenu('closed')
        }}>{t('member.saved.switch')}</button>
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
