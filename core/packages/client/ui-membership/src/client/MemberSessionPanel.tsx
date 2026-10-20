/** Password form state is local to the mounted form; submission clears it immediately. */
import { useEffect, useState } from 'react'
import type { MemberSurfaceProps } from './membership.ts'
import { MemberConnectionCheck } from './MemberConnectionCheck.tsx'
/** Only the Host authenticates and validates account-state. */
export function MemberSessionPanel({useMembership,memberActions,t}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>) {
  const session=useMembership(state=>state), owner=session.display.identity?.memberId??null
  const [phone,setPhone]=useState(''),[password,setPassword]=useState('')
  const available=session.display.status==='signed_out'||session.display.status==='error',busy=!!session.busy||!!session.recovery||session.display.status==='verifying'
  const validPhone=/^1\d{10}$/.test(phone)
  useEffect(()=>{setPassword('')},[session.display.revision,session.display.status,owner])
  return <section className="member-topup-panel"><h2>{t('member.login')}</h2><MemberSessionStatus useMembership={useMembership} memberActions={memberActions} t={t}/>
    {!owner&&<form className="member-password-form" onSubmit={event=>{event.preventDefault();if(validPhone&&password.length&&!busy&&available&&memberActions.loginPassword){const entered=password;setPassword('');void memberActions.loginPassword(phone,entered,owner)}}}>
      <p>{t('member.existingPasswordLogin')}</p>
      <label>{t('member.phone')}<input type="tel" inputMode="numeric" autoComplete="username" maxLength={11} value={phone} disabled={!available||busy} onChange={event=>{setPhone(event.target.value);setPassword('')}}/></label>
      <label>{t('member.password')}<input type="password" autoComplete="current-password" value={password} disabled={!available||busy} onChange={event=>setPassword(event.target.value)}/></label>
      <button type="submit" className="primary-button" disabled={!available||busy||!validPhone||!password.length||!memberActions.loginPassword}>{session.busy?t('member.busy'):t('member.login')}</button>
      {!memberActions.loginPassword&&<p role="status">{t('member.error.MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE')}</p>}
      <p>{t('member.smsRecoveryUnavailable')}</p>
    </form>}
    {owner&&<button type="button" disabled={busy||!memberActions.logout} onClick={()=>void memberActions.logout?.(owner)}>{t('member.logout')}</button>}
  </section>
}

/** Show only Host-confirmed reasons; general failures do not diagnose a remote network or service. */
export function MemberSessionStatus({useMembership,memberActions,t}: Pick<MemberSurfaceProps,'useMembership'|'memberActions'|'t'>) {
  const session=useMembership(state=>state),display=session.display
  const account=display.status==='authenticated'&&display.identity?display.account:undefined
  const next=account?.nextAction
  return <div>
    <MemberConnectionCheck useMembership={useMembership} memberActions={memberActions} t={t}/>
    <p role="status">{t(display.status==='signed_out'&&display.reason?`member.sessionReason.${display.reason}`:`member.session.${display.status}`)}</p>
    {account&&<><p>{t(`member.state.${account.effectiveStatus}`)}</p>{!account.canLogin&&<p>{t('member.memberAccessRestricted')}</p>}</>}
    {display.billingRefreshStatus === 'refreshing' && <p role="status">{t('member.billingRefresh.refreshing')}</p>}
    {display.billingRefreshStatus === 'failed' && <p role="status">{t('member.billingRefresh.failed')}</p>}
    {account?.accessCode==='MEMBERSHIP_NOT_ACTIVE'&&<p>{t('member.membershipInactive')}</p>}
    {(next==='top_up'||next==='contact_support'||next==='await_service'||next==='await_admin_key_binding')&&<p>{t(`member.nextAction.${next}`)}</p>}
    {session.error&&session.error!=='MEMBERSHIP_LOGIN_CANCELLED'&&<p role="alert">{t(`member.error.${session.error}`)}</p>}
    <MemberLoginCancellation useMembership={useMembership} memberActions={memberActions} t={t}/>
    {session.logout&&<p role="status">{t(`member.logout.${session.logout.remote}`)}</p>}
    {session.recovery&&<p role="status">{t(`member.recovery.${session.recovery}`)}</p>}
    {(session.recovery||display.status==='error'||display.status==='unavailable')&&<button type="button" disabled={(session.recovery==='checking'||session.recovery==='operation_checking'||session.recovery==='operation_unrecoverable')||!memberActions.recheck} onClick={() => void memberActions.recheck?.()}>{t(session.recovery==='operation_pending'||session.recovery==='operation_unconfirmed'||session.recovery==='operation_checking'?'member.checkOperation':'member.recheckIdentity')}</button>}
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
