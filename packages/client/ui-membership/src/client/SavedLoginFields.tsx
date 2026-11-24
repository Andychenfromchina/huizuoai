/** Saved passwords never enter this module. A ready field binds a Host account reference. */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { MenuSurface } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MemberActions, MemberSurfaceProps } from './membership.ts'
import type { SavedLoginChoice } from '../types.ts'
import type { SavedLoginChoiceRead } from './session-display.ts'
import type { MembershipSessionView } from './session-display.ts'
import css from './MemberLogin.module.css'

export function useSavedLoginDraft(session: MembershipSessionView, actions: MemberActions) {
  const [phone, updatePhone] = useState(''), [password, updatePassword] = useState('')
  const [selected, setSelected] = useState<{ account: SavedLoginChoice; scope: string }>()
  const [choices, setChoices] = useState<SavedLoginChoice[]>([])
  const [open, setOpen] = useState(false), [loading, setLoading] = useState(false)
  const [managing, setManaging] = useState(false), [activeIndex, setActiveIndex] = useState(0)
  // Why an explicitly opened list has no entries: nothing is remembered, or the remembered accounts could not be read.
  const [notice, setNotice] = useState<'none' | 'unavailable'>()
  const epoch = useRef(0), mounted = useRef(true), loadingRef = useRef(false)
  const choiceScope = useRef<string>(), current = useRef(session)
  current.current = session
  const scope = session.display.operationScope
  const owner = session.display.identity?.memberId ?? null
  const saved = selected && selected.scope === scope && selected.account.phone === phone
    && session.display.rememberedAccounts?.some(account => account.id === selected.account.id && !account.needsPassword)
    ? selected.account : undefined
  const invalidateRead = () => { epoch.current++; loadingRef.current = false; setLoading(false) }
  const close = () => { invalidateRead(); setOpen(false); setManaging(false); setNotice(undefined) }
  const clearPassword = () => { close(); setSelected(undefined); updatePassword('') }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++ } }, [])
  useEffect(() => { close(); setSelected(undefined); setChoices([]) }, [scope, owner])
  const editPhone = (value: string) => {
    close()
    if (selected) updatePassword('') // A saved binding is different from a manual draft.
    setSelected(undefined); updatePhone(value)
  }
  const editPassword = (value: string) => { close(); setSelected(undefined); updatePassword(value) }
  const loadChoices = async (explicit = false) => {
    if (loadingRef.current || open || !actions.getSavedLoginChoices || !scope
      || session.busy || session.recovery || session.display.status === 'verifying') return
    const request = ++epoch.current, expectedOwner = owner
    loadingRef.current = true; setLoading(true); setOpen(true); setManaging(false); setNotice(undefined)
    try {
      const read: SavedLoginChoiceRead = {}
      const result = await actions.getSavedLoginChoices(read)
      if (!mounted.current || request !== epoch.current || current.current.display.operationScope !== scope
        || (current.current.display.identity?.memberId ?? null) !== expectedOwner) return
      choiceScope.current = scope
      setChoices([...result].sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt)))
      setActiveIndex(0)
      // Focus stays quiet; the arrow answers with the reason. Remembered metadata without readable choices is a read failure.
      if (!result.length && explicit) setNotice(read.unavailable || session.display.rememberedAccounts?.length ? 'unavailable' : 'none')
      else if (!result.length) setOpen(false)
    } catch {
      if (mounted.current && request === epoch.current) { setChoices([]); if (explicit) setNotice('unavailable'); else setOpen(false) }
    } finally {
      if (mounted.current && request === epoch.current) { loadingRef.current = false; setLoading(false) }
    }
  }
  const choose = (account: SavedLoginChoice) => {
    if (!scope || choiceScope.current !== scope || session.busy || session.recovery) return false
    close(); updatePhone(account.phone); updatePassword('')
    setSelected(account.needsPassword ? undefined : { account, scope })
    return !account.needsPassword
  }
  return { phone, password, saved, choices, open, loading, managing, activeIndex, owner, notice,
    setManaging, setActiveIndex, editPhone, editPassword, clearPassword, loadChoices, choose, close }
}

type Draft = ReturnType<typeof useSavedLoginDraft>
type Props = Pick<MemberSurfaceProps, 't' | 'memberActions'> & {
  draft: Draft; disabled: boolean
}

/** The popover stays in the form's DOM/focus scope but uses the native top layer. */
export function SavedLoginFields({ draft: d, disabled, memberActions, t }: Props) {
  const id = useId(), phone = useRef<HTMLInputElement>(null), anchor = useRef<HTMLDivElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const skipFocusRead = useRef(false)
  const [shown, setShown] = useState(false), [forget, setForget] = useState<string>()
  const [forgetting, setForgetting] = useState(false), [failed, setFailed] = useState(false)
  const forgetFlight = useRef(false), mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { if (disabled) d.close() }, [disabled])
  useLayoutEffect(() => {
    const node = popup.current, field = anchor.current
    if (!d.open || !node || !field) return
    node.setAttribute('popover', 'manual')
    node.showPopover?.()
    const position = () => {
      const rect = field.getBoundingClientRect(), submit = field.closest('form')?.querySelector<HTMLButtonElement>('button[type="submit"]')
      const below = Math.min(window.innerHeight - rect.bottom - 12,
        (submit?.getBoundingClientRect().top ?? window.innerHeight) - rect.bottom - 8)
      const above = rect.top - 12, up = below < 120 && above > below
      const height = Math.max(40, Math.min(260, up ? above : below))
      Object.assign(node.style, { left: `${Math.max(8, rect.left)}px`, width: `${Math.min(rect.width, window.innerWidth - 16)}px`,
        maxHeight: `${height}px`, top: up ? 'auto' : `${rect.bottom + 4}px`, bottom: up ? `${window.innerHeight - rect.top + 4}px` : 'auto' })
    }
    position()
    window.addEventListener('resize', position); window.addEventListener('scroll', position, true)
    return () => { node.hidePopover?.(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true) }
  }, [d.open, d.managing])
  const choose = (account: SavedLoginChoice) => {
    setShown(false)
    d.choose(account)
  }
  const dismiss = () => {
    d.close()
    if (document.activeElement !== phone.current) { skipFocusRead.current = true; phone.current?.focus() }
  }
  const remove = async () => {
    if (!forget || forgetting || forgetFlight.current || disabled || !memberActions.forgetSavedAccount) return
    const accountId = forget
    forgetFlight.current = true; setForgetting(true); setFailed(false)
    try {
      await memberActions.forgetSavedAccount(accountId, d.owner)
      if (mounted.current) { if (d.saved?.id === accountId) d.clearPassword(); d.close(); setForget(undefined) }
    } catch { if (mounted.current) setFailed(true) }
    finally { forgetFlight.current = false; if (mounted.current) setForgetting(false) }
  }
  return <div className={css.savedFields}>
    <label className={css.label} htmlFor={`${id}-phone`}>{t('member.phone')}</label>
    <div className={css.input} ref={anchor}>
      <span aria-label={t('member.entry.phoneRegion')}>+86</span>
      <input ref={phone} id={`${id}-phone`} type="tel" inputMode="numeric" autoComplete="username" maxLength={11}
        placeholder={t('member.entry.phonePlaceholder')} value={d.phone} disabled={disabled}
        role="combobox" aria-autocomplete="list" aria-expanded={d.open} aria-controls={`${id}-choices`}
        aria-activedescendant={d.open && !d.managing && d.choices[d.activeIndex] ? `${id}-choice-${d.activeIndex}` : undefined}
        onFocus={() => { if (skipFocusRead.current) skipFocusRead.current = false; else void d.loadChoices() }} onClick={() => void d.loadChoices()}
        onChange={event => d.editPhone(event.target.value)}
        onBlur={event => { if (!(event.relatedTarget instanceof Node) || !popup.current?.contains(event.relatedTarget)) d.close() }}
        onKeyDown={event => {
          if (event.key === 'Escape' && d.open) { event.preventDefault(); event.stopPropagation(); d.close() }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!d.open) void d.loadChoices()
            else if (d.choices.length) {
              const next = (d.activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + d.choices.length) % d.choices.length
              d.setActiveIndex(next); document.getElementById(`${id}-choice-${next}`)?.scrollIntoView?.({ block: 'nearest' })
            }
          }
          if (event.key === 'Enter' && d.open) {
            event.preventDefault(); event.stopPropagation()
            const account = d.choices[d.activeIndex]
            if (!d.loading && !d.managing && account) choose(account)
          }
          if (event.key === 'Tab') {
            const manage = popup.current?.querySelector<HTMLButtonElement>('[data-manage-saved]')
            if (!event.shiftKey && manage) { event.preventDefault(); event.stopPropagation(); manage.focus() }
            else d.close()
          }
        }}/>
      {memberActions.getSavedLoginChoices && <button type="button" aria-label={t('member.saved.show')}
        aria-expanded={d.open} disabled={disabled} onMouseDown={event => event.preventDefault()}
        onClick={() => { if (d.open) d.close(); else void d.loadChoices(true) }}>⌄</button>}
    </div>
    {d.open && <MenuSurface ref={popup} className={css.savedPopover}
      onBlur={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) d.close() }}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); dismiss() } }}>
      {d.loading ? <p role="status">{t('member.busy')}</p>
        : d.notice ? <p role="status">{t(d.notice === 'none' ? 'member.saved.none' : 'member.saved.unavailable')}</p> : d.managing ? <div className={css.savedManagement}>
        <div className={css.savedManagementHeading}><strong>{t('member.saved.manage')}</strong>
          <button type="button" onClick={dismiss}>{t('member.saved.close')}</button></div>
        {d.choices.map(account => <div className={css.savedManageRow} key={account.id}>
          <span>{account.phone}</span><button type="button" disabled={disabled || forgetting}
            onClick={() => setForget(account.id)}>{t('member.remember.forget')}</button>
          {forget === account.id && <div className={css.savedConfirm}><span>{t('member.saved.forgetConfirm')}</span>
            <button type="button" disabled={disabled || forgetting} onClick={() => void remove()}>{t('member.saved.confirm')}</button>
            <button type="button" disabled={forgetting} onClick={() => setForget(undefined)}>{t('member.saved.cancel')}</button></div>}
        </div>)}
        {failed && <p role="alert">{t('member.loginFailed')}</p>}
      </div> : <>
        <div id={`${id}-choices`} role="listbox" aria-label={t('member.saved.choose')}>
          {d.choices.map((account, index) => <div role="option" id={`${id}-choice-${index}`} key={account.id}
            aria-selected={index === d.activeIndex} className={css.savedOption}
            onMouseDown={event => event.preventDefault()} onClick={() => choose(account)}>
            <span>{account.phone}</span>{account.needsPassword && <small>{t('member.entry.passwordPlaceholder')}</small>}
          </div>)}
        </div>
        <button data-manage-saved className={css.savedManageButton} type="button" onMouseDown={event => event.preventDefault()}
          onClick={() => { d.setManaging(true); setForget(undefined); setFailed(false) }}>{t('member.saved.manage')}</button>
      </>}
    </MenuSurface>}
    <label className={css.label} htmlFor={`${id}-password`}>{t('member.password')}</label>
    <div className={css.input}>
      <input id={`${id}-password`} type={!d.saved && shown ? 'text' : 'password'} autoComplete="current-password"
        value={d.password} data-saved-credential-ready={!!d.saved || undefined}
        aria-label={d.saved ? t('member.saved.passwordReady') : undefined}
        placeholder={d.saved ? '••••••••' : t('member.entry.passwordPlaceholder')} disabled={disabled}
        onChange={event => d.editPassword(event.target.value)}/>
      <button type="button" aria-label={t(shown ? 'member.entry.hidePassword' : 'member.entry.showPassword')}
        aria-pressed={!d.saved && shown} disabled={disabled || !!d.saved} onClick={() => setShown(!shown)}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>
      </button>
    </div>
  </div>
}
