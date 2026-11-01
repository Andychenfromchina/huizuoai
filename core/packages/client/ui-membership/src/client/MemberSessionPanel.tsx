/** Manual password drafts stay local and survive correctable authentication failures. */
import { useEffect, useRef, useState } from 'react'
import type { MemberSurfaceProps } from './membership.ts'
import { MemberConnectionCheck } from './MemberConnectionCheck.tsx'
/** Only the Host authenticates and validates account-state. */
export function MemberSessionPanel({useMembership,memberActions,t}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>) {
  const session=useMembership(state=>state), owner=session.display.identity?.memberId??null
  const [phone,setPhone]=useState(''),[password,setPassword]=useState('')
  const [rememberPassword,setRememberPassword]=useState(false)
  const [unexpectedFailure,setUnexpectedFailure]=useState(false)
  const submitted=useRef(false)
  const available=session.display.status==='signed_out'||session.display.status==='error',busy=!!session.busy||!!session.recovery||session.display.status==='verifying'
  const validPhone=/^1\d{10}$/.test(phone)
  useEffect(()=>{
    if(owner!==null||session.error==='MEMBERSHIP_LOGIN_CANCELLED'||session.cancelStatus==='requested')setPassword('')
  },[owner,session.error,session.cancelStatus])
  return <section className="member-topup-panel"><h2>{t('member.login')}</h2><MemberSessionStatus useMembership={useMembership} memberActions={memberActions} t={t} loginFailed={unexpectedFailure}/>
    {!owner&&<form className="member-password-form" onSubmit={event=>{
      event.preventDefault()
      if(!validPhone||!password.length||busy||!available||submitted.current||!memberActions.loginPassword)return
      submitted.current=true;setUnexpectedFailure(false)
      const login=memberActions.loginPassword
      void (async()=>{try{await (rememberPassword?login(phone,password,owner,undefined,true):login(phone,password,owner))}catch{setUnexpectedFailure(true)}finally{submitted.current=false}})()
    }}>
      <label>{t('member.phone')}<input type="tel" inputMode="numeric" autoComplete="username" maxLength={11} value={phone} disabled={!available||busy} onChange={event=>setPhone(event.target.value)}/></label>
      <label>{t('member.password')}<input type="password" autoComplete="current-password" value={password} disabled={!available||busy} onChange={event=>setPassword(event.target.value)}/></label>
      <label><input type="checkbox" checked={rememberPassword} disabled={busy} onChange={event=>setRememberPassword(event.target.checked)}/>{t('member.remember.password')}</label>
      <button type="submit" className="primary-button" disabled={!available||busy||!validPhone||!password.length||!memberActions.loginPassword}>{session.busy?t('member.busy'):t('member.login')}</button>
    </form>}
    <RememberedMemberAccounts useMembership={useMembership} memberActions={memberActions} t={t} onSelect={()=>setPassword('')}/>
    {owner&&<button type="button" disabled={busy||!memberActions.logout} onClick={()=>void memberActions.logout?.(owner)}>{t('member.logout')}</button>}
  </section>
}

/** Show only Host-confirmed reasons; general failures do not diagnose a remote network or service. */
export function MemberSessionStatus({useMembership,memberActions,t,loginFailed=false}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>&{loginFailed?:boolean}) {
  const session=useMembership(state=>state),display=session.display
  if(display.status!=='authenticated'||!display.identity) {
    const failed=!session.busy && display.status!=='verifying'
      && session.recovery!=='checking' && session.recovery!=='owner_verifying'
      && session.recovery!=='operation_pending' && session.recovery!=='operation_checking' && (loginFailed
      || (session.error&&session.error!=='MEMBERSHIP_LOGIN_CANCELLED')
      || session.recovery
      || display.status==='error'||display.status==='unavailable')
    return failed?<p role="alert">{t('member.loginFailed')}</p>:null
  }
  const account=display.account
  const next=account?.nextAction
  return <div>
    {display.sessionPersistence==='temporary'&&<p role="status">{t('member.remember.temporary')}</p>}
    {display.passwordStorageStatus&&<p role="status">{t(`member.remember.${display.passwordStorageStatus}`)}</p>}
    <MemberConnectionCheck useMembership={useMembership} memberActions={memberActions} t={t}/>
    <p role="status">{t('member.session.authenticated')}</p>
    {account&&<><p>{t(`member.state.${account.effectiveStatus}`)}</p>{!account.canLogin&&<p>{t('member.memberAccessRestricted')}</p>}</>}
    {display.billingRefreshStatus === 'refreshing' && <p role="status">{t('member.billingRefresh.refreshing')}</p>}
    {display.billingRefreshStatus === 'failed' && <p role="status">{t('member.billingRefresh.failed')}</p>}
    {account?.accessCode==='MEMBERSHIP_NOT_ACTIVE'&&<p>{t('member.membershipInactive')}</p>}
    {(next==='top_up'||next==='contact_support'||next==='await_service'||next==='await_admin_key_binding')&&<p>{t(`member.nextAction.${next}`)}</p>}
    {session.error&&session.error!=='MEMBERSHIP_LOGIN_CANCELLED'&&<p role="alert">{t(`member.error.${session.error}`)}</p>}
    <MemberLoginCancellation useMembership={useMembership} memberActions={memberActions} t={t}/>
    {session.logout&&<p role="status">{t(`member.logout.${session.logout.remote}`)}</p>}
    {session.recovery&&<p role="status">{t(`member.recovery.${session.recovery}`)}</p>}
    {session.recovery&&<button type="button" disabled={(session.recovery==='checking'||session.recovery==='operation_checking'||session.recovery==='operation_unrecoverable')||!memberActions.recheck} onClick={() => void memberActions.recheck?.()}>{t(session.recovery==='operation_pending'||session.recovery==='operation_unconfirmed'||session.recovery==='operation_checking'?'member.checkOperation':'member.recheckIdentity')}</button>}
  </div>
}

/** Only opaque account references and masked metadata enter the shared account chooser. */
export function RememberedMemberAccounts({useMembership,memberActions,t,loginDisabled=false,acknowledgedLogoutScope,onSelect}:
  Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>&{loginDisabled?:boolean;acknowledgedLogoutScope?:string;onSelect?:()=>void}) {
  const session=useMembership(state=>state),display=session.display,owner=display.identity?.memberId??null
  const accounts=display.rememberedAccounts??[],submitted=useRef(false)
  const [pending,setPending]=useState(false),[failed,setFailed]=useState(false)
  const busy=pending||!!session.busy||!!session.recovery||display.status==='verifying'
  const run=(action:()=>Promise<void>)=>{
    if(busy||submitted.current)return
    submitted.current=true;setPending(true);setFailed(false)
    void Promise.resolve().then(action).catch(()=>setFailed(true)).finally(()=>{submitted.current=false;setPending(false)})
  }
  if(!accounts.length)return null
  return <section aria-label={t('member.remember.accounts')}>
    <p>{t('member.remember.accounts')}</p>
    {accounts.map(account=><div key={account.id}>
      <span>{account.maskedPhone}</span>
      {account.needsPassword&&<p role="status">{t('member.remember.needsPassword')}</p>}
      {(!owner||account.current===false)&&<button type="button" disabled={busy||loginDisabled||account.needsPassword||!memberActions.loginSaved}
        onClick={()=>run(async()=>{onSelect?.();await memberActions.loginSaved!(account.id,owner,acknowledgedLogoutScope)})}>{t('member.remember.continue')}</button>}
      <button type="button" disabled={busy||!memberActions.forgetSavedAccount}
        onClick={()=>run(()=>memberActions.forgetSavedAccount!(account.id,owner))}>{t('member.remember.forget')}</button>
    </div>)}
    {failed&&<p role="alert">{t(owner?'member.error.MEMBERSHIP_SESSION_UNAVAILABLE':'member.loginFailed')}</p>}
  </section>
}

/** All login surfaces consume the same cancellation presentation; no ref enters React. */
export function MemberLoginCancellation({useMembership,memberActions,t}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>) {
  const session=useMembership(state=>state)
  const cancelled=session.error==='MEMBERSHIP_LOGIN_CANCELLED'
  if(!session.loginPending && !cancelled)return null
  return <div>
    {session.loginPending&&<>
      <button type="button" disabled={session.cancelBusy||session.cancelStatus==='requested'||session.cancelStatus==='settled'||!memberActions.cancelLogin} onClick={()=>void memberActions.cancelLogin?.()}>{t(session.cancelStatus==='requesting'?'member.cancel.requesting':'member.cancel.action')}</button>
      <p role="status">{t('member.cancel.closeHint')}</p>
    </>}
    {cancelled&&<p role="status">{t('member.error.MEMBERSHIP_LOGIN_CANCELLED')}</p>}
    {session.cancelStatus&&<p role="status">{t(`member.cancel.${session.cancelStatus}`)}</p>}
    {session.loginPending&&!memberActions.cancelLogin&&<p role="status">{t('member.cancel.unsupported')}</p>}
    {(cancelled||session.cancelStatus==='requested')&&<p>{t('member.cancel.remoteHint')}</p>}
  </div>
}
