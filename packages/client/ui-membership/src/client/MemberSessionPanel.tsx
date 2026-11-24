/** Manual password drafts stay local and survive correctable authentication failures. */
import { useEffect, useRef, useState } from 'react'
import type { MemberSurfaceProps } from './membership.ts'
import { SavedLoginFields, useSavedLoginDraft } from './SavedLoginFields.tsx'
/** Only the Host authenticates and validates account-state. */
export function MemberSessionPanel({useMembership,memberActions,t,switching=false}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>&{switching?:boolean}) {
  const session=useMembership(state=>state), owner=session.display.identity?.memberId??null
  const draft=useSavedLoginDraft(session,memberActions),{phone,password,saved}=draft
  const [rememberPassword,setRememberPassword]=useState(false)
  const [unexpectedFailure,setUnexpectedFailure]=useState(false)
  const submitted=useRef(false)
  const available=session.display.status==='signed_out'||session.display.status==='error'||session.display.status==='authenticated',busy=!!session.busy||!!session.recovery||session.display.status==='verifying'
  const validPhone=/^1\d{10}$/.test(phone)
  useEffect(()=>{
    if(owner!==null||session.error==='MEMBERSHIP_LOGIN_CANCELLED'||session.cancelStatus==='requested')draft.clearPassword()
  },[owner,session.error,session.cancelStatus])
  return <section className="member-topup-panel"><h2>{t('member.login')}</h2><MemberSessionStatus useMembership={useMembership} memberActions={memberActions} t={t} loginFailed={unexpectedFailure}/>
    {(!owner||switching)&&<form className="member-password-form" onSubmit={event=>{
      event.preventDefault()
      if(!validPhone||!(saved?memberActions.loginSaved:password&&memberActions.loginPassword)||busy||!available||submitted.current)return
      submitted.current=true;setUnexpectedFailure(false)
      draft.close()
      void (async()=>{try{await (saved?memberActions.loginSaved!(saved.id,owner):rememberPassword?memberActions.loginPassword!(phone,password,owner,undefined,true):memberActions.loginPassword!(phone,password,owner))}catch{if(saved)draft.clearPassword();setUnexpectedFailure(true)}finally{submitted.current=false}})()
    }}>
      <SavedLoginFields draft={draft} memberActions={memberActions} t={t} disabled={!available||busy}/>
      <label><input type="checkbox" checked={!!saved||rememberPassword} disabled={busy||!!saved} onChange={event=>setRememberPassword(event.target.checked)}/>{t('member.remember.password')}</label>
      <button type="submit" className="primary-button" disabled={!available||busy||!validPhone||!(saved?memberActions.loginSaved:password&&memberActions.loginPassword)}>{session.busy?t('member.busy'):t('member.login')}</button>
    </form>}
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
    {display.passwordStorageStatus==='not_saved'&&<p role="status">{t('member.remember.not_saved')}</p>}
    {account&&account.effectiveStatus!=='active'&&<p>{t(`member.state.${account.effectiveStatus}`)}</p>}
    {account&&!account.canLogin&&<p>{t('member.memberAccessRestricted')}</p>}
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
