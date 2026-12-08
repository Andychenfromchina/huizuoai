/** Guest presentation consumes only the existing Host-verified membership display. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Modal, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemberSurfaceProps } from './membership.ts'
import { SavedLoginFields, useSavedLoginDraft } from './SavedLoginFields.tsx'
import { MemberBrandMark } from './MemberSurface.tsx'
import { priorLogoutRecoveryScope } from './session-display.ts'
import { MemberSessionStatus } from './MemberSessionPanel.tsx'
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
    {owner !== null && <div key={owner} ref={retained} hidden={!unlocked} aria-hidden={!unlocked || undefined} className={css.retained}>
      {display.sessionPersistence === 'temporary' && <p role="status">{props.t('member.remember.temporary')}</p>}
      {display.passwordStorageStatus === 'not_saved' && <p role="status">{props.t('member.remember.not_saved')}</p>}
      {props.children}
    </div>}
    {!unlocked && (verifiedOwner !== null && owner !== null
      ? <div className={css.switching} role="status"><MemberBrandMark size={56}/><p>{props.t('member.entry.switchPending')}</p></div>
      : <MemberLoginWorkspace {...props}/>)}
  </div>
}

/** A guest workspace contains no business controls or prior account content. */
export function MemberLoginWorkspace(props: LoginProps) {
  const { t, useMembership, memberActions } = props
  const session = useMembership(state => state)
  const [open, setOpen] = useState(false)
  const restoreFailed = session.display.reason === 'restore_unavailable'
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
        <button ref={trigger} type="button" className={css.primary} onClick={() => { setOpen(true) }}>{t('member.entry.goLogin')}</button>
      </aside>
      <main className={css.main}>
        <div className={css.welcome}><MemberBrandMark size={56}/><h1>{t('member.entry.headline')}</h1></div>
        <span className={css.badge}>{t('member.entry.workbench')}</span>
        <div className={css.composer} aria-disabled="true">
          <p><svg width="18" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V6a4 4 0 0 1 8 0v4"/></svg> {t('member.entry.composer')}</p>
          <div><button type="button" disabled aria-label={t('member.entry.attachment')}>＋</button><button type="button" disabled aria-label={t('member.entry.send')}>↑</button></div>
        </div>
        <p className={css.hint} role="status">{t(restoreFailed ? 'member.error.MEMBERSHIP_RESTORE_UNAVAILABLE'
          : session.display.status === 'verifying' || session.recovery === 'owner_verifying' ? 'member.entry.restoring' : 'member.entry.loginHint')}</p>
        {restoreFailed && <button type="button" className={css.retry} disabled={!memberActions.refresh || !!session.busy || !!session.recovery}
          onClick={() => void memberActions.refresh?.(null)}>{t('member.entry.retryConnection')}</button>}
      </main>
    </div>
    {open && <MemberLoginDialog {...props} onClose={close}/>}
  </>
}

/** Keep a manual draft through validation; discard it on close, cancellation or successful authentication. */
export function MemberLoginDialog({ useMembership, memberActions, t, onClose }: LoginProps & { onClose: () => void }) {
  const session = useMembership(state => state)
  const tabId = useId()
  const [tab, setTab] = useState<'login' | 'register'>('login')
  const [agreed, setAgreed] = useState(false)
  const [unexpectedFailure, setUnexpectedFailure] = useState(false)
  const [usePassword, setUsePassword] = useState(false)
  const phoneField = useRef<HTMLDivElement>(null)
  const [legal, setLegal] = useState<'terms' | 'privacy' | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const submitted = useRef(false)
  const recoveryScope = priorLogoutRecoveryScope(session)
  const restoring = session.display.status === 'error' && session.display.reason === 'restore_unavailable'
  const checkingLoginStatus = session.recovery === 'operation_checking'
  const showLoginStatusAction = checkingLoginStatus || session.recovery === 'operation_pending'
    || session.recovery === 'operation_unconfirmed'
  const busy = !!session.busy || !!session.recovery || session.display.status === 'verifying'
  const available = session.display.status === 'signed_out' || session.display.status === 'error' && (!restoring || usePassword)
  const draft = useSavedLoginDraft(session, memberActions,
    tab === 'login' && available && !busy && !session.loginPending && !session.observedIdentityChange)
  const { phone, password, saved } = draft
  const canSubmit = available && !busy && agreed && /^1\d{10}$/.test(phone)
    && (saved ? !!memberActions.loginSaved : password.length > 0 && password.length <= 128 && !!memberActions.loginPassword)
  useEffect(() => {
    if (session.display.status === 'authenticated' || session.error === 'MEMBERSHIP_LOGIN_CANCELLED'
      || session.cancelStatus === 'requested' || session.recovery === 'operation_unconfirmed') draft.clearPassword()
  }, [session.display.status, session.error, session.cancelStatus, session.recovery])
  useEffect(() => {
    if (session.display.status === 'authenticated' && session.display.identity) onClose()
  }, [session.display.status, session.display.identity, onClose])
  useLayoutEffect(() => {
    const root = body.current
    if (!root) return
    const focusables = () => [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [tabindex="0"]')]
      .filter(item => item.tabIndex >= 0 && !item.closest('[hidden]'))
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
  const selectTab = (next: typeof tab) => {
    if (tab !== next) {
      setTab(next)
      draft.clearPassword()
      setLegal(null)
    }
    document.getElementById(`${tabId}-${next}`)?.focus()
  }
  return <Modal open headless title={t('member.entry.welcome')} onClose={onClose} className={css.modal ?? ''}>
    <div ref={body} className={css.dialog}>
      <button type="button" className={css.close} aria-label={t('member.entry.close')} onClick={onClose}>×</button>
      <header><h2>{t('member.entry.welcome')}</h2></header>
      <div role="tablist" aria-label={t('member.entry.accountAccess')} className={css.tabs}>
        {(['login', 'register'] as const).map(id => <button key={id} id={`${tabId}-${id}`} type="button"
          role="tab" aria-selected={tab === id} aria-controls={`${tabId}-panel`} tabIndex={tab === id ? 0 : -1}
          onClick={() => { selectTab(id) }} onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            selectTab(id === 'login' ? 'register' : 'login')
          }}>{t(`member.entry.${id}`)}</button>)}
      </div>
      <div role="tabpanel" id={`${tabId}-panel`} aria-labelledby={`${tabId}-${tab}`}>
        {tab === 'register' ? <div className={css.register}>
          <p role="status">{t('member.entry.registrationUnavailable')}</p>
          <button type="button" className={css.primary} onClick={() => { selectTab('login') }}>{t('member.entry.existingLogin')}</button>
        </div> : <>
          {restoring && !busy && <div className={css.note}>
            <p role="status">{t('member.error.MEMBERSHIP_RESTORE_UNAVAILABLE')}</p>
            <button className={css.retry} type="button" disabled={!memberActions.refresh}
              onClick={() => { setUsePassword(false); void memberActions.refresh?.(null) }}>{t('member.entry.retryConnection')}</button>
            {!usePassword && <button className={css.retry} type="button" onClick={() => {
              setUsePassword(true); requestAnimationFrame(() => phoneField.current?.querySelector('input')?.focus())
            }}>{t('member.entry.usePassword')}</button>}
          </div>}
          {!showLoginStatusAction &&
            <MemberSessionStatus useMembership={useMembership} memberActions={memberActions} t={t} loginFailed={unexpectedFailure}/>}
          {(!restoring || usePassword) && <form onSubmit={(event) => {
            event.preventDefault()
            if (!canSubmit || submitted.current) return
            const submit = saved ? memberActions.loginSaved?.bind(memberActions, saved.id, null, recoveryScope)
              : memberActions.loginPassword?.bind(memberActions, phone, password, null, recoveryScope, true)
            if (!submit) return
            submitted.current = true; setUnexpectedFailure(false)
            if (saved || recoveryScope !== undefined) draft.clearPassword(); else draft.close()
            // The explicit submit acknowledges the exact current Host logout scope.
            void submit().catch(() => { setUnexpectedFailure(true) }).finally(() => { submitted.current = false })
          }}>
            <div ref={phoneField}><SavedLoginFields draft={draft} memberActions={memberActions} t={t} disabled={!available || busy}/></div>
            <div className={css.agreement}><label><input type="checkbox" checked={agreed} disabled={busy} onChange={(event) => { setAgreed(event.target.checked) }}/>{t('member.entry.agreement')}</label><button type="button" onClick={() => { setLegal('terms') }}>{t('member.entry.terms')}</button><button type="button" onClick={() => { setLegal('privacy') }}>{t('member.privacy')}</button></div>
            {legal && <p role="status" className={css.note}>{t('member.entry.legalUnavailable')}</p>}
            {showLoginStatusAction && session.unconfirmedStage === 'credential_commit'
                && <p role="status" className={css.note}>{t('member.recovery.credentialCommit')}</p>}
            <button type={showLoginStatusAction ? 'button' : 'submit'} className={css.primary}
              disabled={showLoginStatusAction ? checkingLoginStatus || !memberActions.recheck : !canSubmit}
              aria-busy={checkingLoginStatus || undefined}
              onClick={showLoginStatusAction ? () => void memberActions.recheck?.() : undefined}>
              {t(showLoginStatusAction
                ? checkingLoginStatus ? 'member.entry.checkingLoginStatus' : 'member.entry.checkLoginStatus'
                : session.busy ? 'member.busy' : 'member.entry.login')}
            </button>
          </form>}
        </>}
      </div>
    </div>
  </Modal>
}
