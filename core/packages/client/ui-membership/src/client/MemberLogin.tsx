/** Guest presentation consumes only the existing Host-verified membership display. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Modal, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemberSurfaceProps } from './membership.ts'
import { MemberLoginCancellation } from './MemberSessionPanel.tsx'
import { MemberConnectionCheck } from './MemberConnectionCheck.tsx'
import { MemberBrandMark } from './MemberSurface.tsx'
import { priorLogoutRecoveryScope, type MembershipSessionView } from './session-display.ts'
import css from './MemberLogin.module.css'

type LoginProps = Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>

/** Keep same-owner drafts mounted; switch only after the shared mirror completed workspace rebinding. */
export function MemberAccess(props: LoginProps & { children: ReactNode }) {
  const session = props.useMembership(state => state)
  const display = session.display
  const verifiedOwner = display.status === 'authenticated' ? display.identity?.memberId ?? null : null
  const [owner, setOwner] = useState(verifiedOwner)
  useLayoutEffect(() => {
    if (verifiedOwner !== null && !session.observedIdentityChange && !session.recovery && !session.busy) setOwner(verifiedOwner)
  }, [verifiedOwner, session.observedIdentityChange, session.recovery, session.busy])
  const unlocked = !session.recovery && !session.busy && owner !== null && owner === verifiedOwner && !session.observedIdentityChange
  const retained = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { retained.current?.toggleAttribute('inert', !unlocked) }, [unlocked, owner])
  return <div className={css.access}>
    {owner !== null && <div key={owner} ref={retained} hidden={!unlocked} aria-hidden={!unlocked || undefined} className={css.retained}>{props.children}</div>}
    {!unlocked && (verifiedOwner !== null && owner !== null
      ? <div className={css.switching} role="status"><MemberBrandMark size={56}/><p>{props.t('member.entry.switchPending')}</p></div>
      : <MemberLoginWorkspace {...props}/>)}
  </div>
}

/** A guest workspace contains no business controls or prior account content. */
export function MemberLoginWorkspace(props: LoginProps) {
  const { t, useMembership } = props
  const session = useMembership(state => state)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const guest = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Native inert removes the entire backdrop from pointer and keyboard navigation.
    guest.current?.toggleAttribute('inert', open)
  }, [open])
  const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()) }
  return <>
    <div className={css.workspace} ref={guest} aria-hidden={open || undefined}>
      <aside className={css.sidebar}>
        <div className={css.brand}><MemberBrandMark size={48}/><strong>{t('member.brand')}</strong></div>
        <button type="button" disabled className={css.newTask}>＋ {t('member.entry.newTask')}</button>
        <p>{t('member.entry.workspaces')}</p>
        <div className={css.emptyWorkspace}><IconFolderOpenOutlineRegular size={24}/>{t('member.entry.workspaceAfterLogin')}</div>
        <button ref={trigger} type="button" className={css.primary} onClick={() => setOpen(true)}>{t('member.entry.goLogin')}</button>
      </aside>
      <main className={css.main}>
        <div className={css.welcome}><MemberBrandMark size={56}/><h1>{t('member.entry.headline')}</h1></div>
        <span className={css.badge}>{t('member.entry.workbench')}</span>
        <div className={css.composer} aria-disabled="true">
          <p><svg width="18" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></svg> {t('member.entry.composer')}</p>
          <div><button type="button" disabled aria-label={t('member.entry.attachment')}>＋</button><button type="button" disabled aria-label={t('member.entry.send')}>↑</button></div>
        </div>
        <p className={css.hint} role="status">{t(session.display.status === 'signed_out' ? 'member.entry.loginHint' : session.display.status === 'verifying' ? 'member.entry.restoring' : 'member.entry.connectionUnknown')}</p>
        <MemberLoginCancellation {...props}/>
        {session.recovery && <p className={css.hint} role="status">{t(`member.recovery.${session.recovery}`)}</p>}
        {(session.recovery || session.display.status === 'error' || session.display.status === 'unavailable') && props.memberActions.recheck && <button type="button" className={css.retry} disabled={(session.recovery==='checking'||session.recovery==='operation_checking'||session.recovery==='operation_unrecoverable')} onClick={() => void props.memberActions.recheck?.()}>{t(session.recovery==='operation_pending'||session.recovery==='operation_unconfirmed'||session.recovery==='operation_checking'?'member.checkOperation':'member.recheckIdentity')}</button>}
        {(session.display.status === 'error' || session.display.status === 'unavailable') && <MemberConnectionCheck {...props}/>}
        {session.display.status === 'signed_out' && session.display.reason && <p className={css.hint}>{t(`member.sessionReason.${session.display.reason}`)}</p>}
      </main>
    </div>
    {open && <MemberLoginDialog {...props} onClose={close}/>}
  </>
}

/** Password entry is local and discarded on close, tab change, identity change and submit. */
export function MemberLoginDialog({ useMembership, memberActions, t, onClose }: LoginProps & { onClose: () => void }) {
  const session = useMembership(state => state)
  const [tab, setTab] = useState<'login' | 'register'>('login')
  const [phone, setPhone] = useState(''), [password, setPassword] = useState('')
  const [shown, setShown] = useState(false), [agreed, setAgreed] = useState(false)
  const [unexpectedFailure, setUnexpectedFailure] = useState(false)
  const [acknowledgedSnapshot, setAcknowledgedSnapshot] = useState<MembershipSessionView>()
  const [legal, setLegal] = useState<'terms' | 'privacy' | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const submitted = useRef(false)
  const recoveryScope = priorLogoutRecoveryScope(session)
  const confirmationRequired = recoveryScope !== undefined && acknowledgedSnapshot !== session
  const busy = !!session.busy || !!session.recovery || session.display.status === 'verifying' || confirmationRequired
  const available = session.display.status === 'signed_out' || session.display.status === 'error'
  useEffect(() => { setPassword(''); setShown(false) }, [session.display.revision, session.display.status])
  useEffect(() => {
    if (session.display.status === 'authenticated' && session.display.identity) onClose()
  }, [session.display.status, session.display.identity, onClose])
  useLayoutEffect(() => {
    const root = body.current
    if (!root) return
    const focusables = () => [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')]
    const first = () => focusables()[0]?.focus()
    first()
    const focus = (event: FocusEvent) => { if (event.target instanceof Node && !root.contains(event.target)) first() }
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const items = focusables(), index = items.indexOf(document.activeElement as HTMLElement)
      if (event.shiftKey && index <= 0) { event.preventDefault(); items.at(-1)?.focus() }
      else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); first() }
    }
    document.addEventListener('focusin', focus); root.addEventListener('keydown', key)
    return () => { document.removeEventListener('focusin', focus); root.removeEventListener('keydown', key) }
  }, [])
  const select = (next: 'login' | 'register') => { setTab(next); setPassword(''); setShown(false); setLegal(null); setAcknowledgedSnapshot(undefined) }
  return <Modal open headless title={t('member.entry.welcome')} onClose={onClose} className={css.modal!}>
    <div ref={body} className={css.dialog}>
      <button type="button" className={css.close} aria-label={t('member.entry.close')} onClick={onClose}>×</button>
      <header><MemberBrandMark size={64}/><h2>{t('member.entry.welcome')}</h2><p>{t('member.entry.subtitle')}</p></header>
      <div role="tablist" aria-label={t('member.entry.accountAccess')} className={css.tabs}>
        {(['login', 'register'] as const).map(id => <button type="button" key={id} id={`member-${id}-tab`} role="tab" aria-selected={tab === id} aria-controls="member-login-panel" tabIndex={tab === id ? 0 : -1} onClick={() => select(id)} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); const next = id === 'login' ? 'register' : 'login'; select(next); document.getElementById(`member-${next}-tab`)?.focus() } }}>{t(`member.entry.${id}`)}</button>)}
      </div>
      <MemberLoginCancellation useMembership={useMembership} memberActions={memberActions} t={t}/>
      <div role="tabpanel" id="member-login-panel" aria-labelledby={`member-${tab}-tab`}>
        {tab === 'register' ? <div className={css.register}><p role="status">{t('member.entry.registrationUnavailable')}</p><button type="button" className={css.primary} onClick={() => select('login')}>{t('member.entry.existingLogin')}</button></div> : <form onSubmit={event => {
          event.preventDefault()
          if (!available || busy || submitted.current || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword) return
          submitted.current = true; setUnexpectedFailure(false)
          const entered = password, acknowledged = acknowledgedSnapshot === session ? recoveryScope : undefined
          setPassword(''); setShown(false); setAcknowledgedSnapshot(undefined)
          const result = acknowledged === undefined ? memberActions.loginPassword(phone, entered, null)
            : memberActions.loginPassword(phone, entered, null, acknowledged)
          void result.catch(() => { setUnexpectedFailure(true) }).finally(() => { submitted.current = false })
        }}>
          {recoveryScope !== undefined && <div className={css.note} role="status">
            <p>{t('member.priorLogout.explanation')}</p>
            {confirmationRequired
              ? <button type="button" className={css.primary} onClick={() => {
                  setAcknowledgedSnapshot(session); setPassword(''); setShown(false)
                }}>{t('member.priorLogout.confirm')}</button>
              : <p>{t('member.priorLogout.ready')}</p>}
          </div>}
          <label className={css.label} htmlFor="member-login-phone">{t('member.phone')}</label>
          <div className={css.input}><span aria-label={t('member.entry.phoneRegion')}>+86</span><input id="member-login-phone" type="tel" inputMode="numeric" autoComplete="username" maxLength={11} placeholder={t('member.entry.phonePlaceholder')} value={phone} disabled={!available || busy} onChange={event => { setPhone(event.target.value); setPassword('') }}/></div>
          <label className={css.label} htmlFor="member-login-password">{t('member.password')}</label>
          <div className={css.input}><input id="member-login-password" type={shown ? 'text' : 'password'} autoComplete="current-password" placeholder={t('member.entry.passwordPlaceholder')} value={password} disabled={!available || busy} onChange={event => setPassword(event.target.value)}/><button type="button" aria-label={t(shown ? 'member.entry.hidePassword' : 'member.entry.showPassword')} aria-pressed={shown} disabled={busy} onClick={() => setShown(!shown)}><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg></button></div>
          <div className={css.agreement}><label><input type="checkbox" checked={agreed} disabled={busy} onChange={event => setAgreed(event.target.checked)}/>{t('member.entry.agreement')}</label><button type="button" onClick={() => setLegal('terms')}>{t('member.entry.terms')}</button><button type="button" onClick={() => setLegal('privacy')}>{t('member.privacy')}</button></div>
          {legal && <p role="status" className={css.note}>{t('member.entry.legalUnavailable')}</p>}
          {unexpectedFailure && <p role="alert" className={css.note}>{t('member.error.MEMBERSHIP_SESSION_UNAVAILABLE')}</p>}
          {session.recovery && <><p role="status" className={css.note}>{t(`member.recovery.${session.recovery}`)}</p><button type="button" disabled={(session.recovery==='checking'||session.recovery==='operation_checking'||session.recovery==='operation_unrecoverable')||!memberActions.recheck} onClick={()=>void memberActions.recheck?.()}>{t(session.recovery==='operation_pending'||session.recovery==='operation_unconfirmed'||session.recovery==='operation_checking'?'member.checkOperation':'member.recheckIdentity')}</button></>}
          {session.error && session.error!=='MEMBERSHIP_LOGIN_CANCELLED' && <p role="alert" className={css.note}>{t(`member.error.${session.error}`)}</p>}
          {(!available || !memberActions.loginPassword) && <p role="status" className={css.note}>{t(session.busy ? 'member.entry.restoring' : 'member.entry.connectionUnknown')}</p>}
          <button type="submit" className={css.primary} disabled={!available || busy || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword}>{t(session.busy ? 'member.busy' : 'member.entry.login')}</button>
        </form>}
      </div>
    </div>
  </Modal>
}
