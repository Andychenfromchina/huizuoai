import { useEffect, useRef, useState } from 'react'
import type { MemberSurfaceProps } from './membership.ts'

type Props = Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>
type CheckResult = Extract<Awaited<ReturnType<NonNullable<Props['memberActions']['checkConnection']>>>, {ok:true}>['value']
type State = { kind: 'idle' | 'checking' | 'failed' | 'cancelled'; result?: never; failure?: 'login' | 'changed' } | { kind: 'done'; result: CheckResult }

/** Local read feedback only: never publish an identity or change a business task. */
export function MemberConnectionCheck({ useMembership, memberActions, t }: Props) {
  const session = useMembership(s => s)
  const owner = session.display.status === 'authenticated' ? session.display.identity?.memberId ?? null : null
  const revision = session.display.revision
  const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange
  const [state, setState] = useState<State>({kind:'idle'})
  const current = useRef({ owner, revision, allowed, display: session.display })
  current.current = { owner, revision, allowed, display: session.display }
  const generation = useRef(0)
  const finishWait = useRef<(() => void) | null>(null)
  const invalidate = () => { generation.current++; finishWait.current?.(); finishWait.current = null }
  useEffect(() => { invalidate(); setState({kind:'idle'}); return invalidate }, [session.display, allowed])
  const check = async () => {
    if (!allowed || !owner || !memberActions.checkConnection || finishWait.current) return
    const capturedDisplay = session.display
    const ticket = ++generation.current
    setState({kind:'checking'})
    const result = await new Promise<Awaited<ReturnType<NonNullable<Props['memberActions']['checkConnection']>>> | undefined>(resolve => {
      const finish = (value?: Awaited<ReturnType<NonNullable<Props['memberActions']['checkConnection']>>>) => { clearTimeout(timer); resolve(value) }
      const timer = setTimeout(() => finish(), 15_000)
      finishWait.current = () => finish()
      try { void memberActions.checkConnection!(owner, revision).then(finish, () => finish()) } catch { finish() }
    })
    if (generation.current !== ticket || current.current.display !== capturedDisplay || current.current.owner !== owner || current.current.revision !== revision || !current.current.allowed) return
    finishWait.current = null
    if (!result?.ok) {
      const reason = result && result.error.code === 'membership/rejected' ? result.error.details.reason : null
      const failure = reason === 'MEMBERSHIP_LOGIN_REQUIRED' ? 'login' : reason === 'MEMBERSHIP_READ_SESSION_CHANGED' || reason === 'MEMBERSHIP_SESSION_CHANGED' ? 'changed' : undefined
      setState({kind:'failed', ...(failure ? {failure} : {})}); return
    }
    const value = result.value
    const reasons = ['MEMBERSHIP_LOGIN_REQUIRED','MEMBERSHIP_LOGIN_DENIED','MEMBERSHIP_READ_FAILED','MEMBERSHIP_READ_CONTRACT_INVALID','MEMBERSHIP_READ_TIMEOUT']
    if (!value || value.memberId !== owner || value.revision !== revision || !value.checks || !['identity','wallet','accountState'].every(key => {
      const item = value.checks[key as keyof typeof value.checks]
      return item && (item.status === 'failed' ? reasons.includes(item.reason) : (item.status === 'verified' || item.status === 'not_run') && item.reason === null)
    })) { setState({kind:'failed'}); return }
    setState({kind:'done',result:result.value})
  }
  return <section aria-label={t('member.connection.title')}>
    <button type="button" disabled={!allowed || !memberActions.checkConnection || state.kind==='checking'} onClick={() => void check()}>{t('member.connection.check')}</button>
    {state.kind==='checking' && <button type="button" onClick={() => { invalidate(); setState({kind:'cancelled'}) }}>{t('member.connection.cancel')}</button>}
    <p>{t('member.connection.hint')}</p>
    {!allowed && <p role="status">{t('member.connection.loginRequired')}</p>}
    {state.kind!=='idle' && state.kind!=='done' && <p role="status">{t(`member.connection.${state.kind}`)}</p>}
    {state.kind==='failed' && state.failure && <p role="status">{t(`member.connection.${state.failure}`)}</p>}
    {state.kind==='done' && <ul aria-label={t('member.connection.results')}>{(['identity','wallet','accountState'] as const).map(key => {
      const item = state.result.checks[key]
      return <li key={key}>{t(`member.connection.${key}`)}：{t(item.status==='failed'?'member.connection.failedResult':`member.connection.${item.status}`)}{item.reason && ' · ' + t(`member.connection.reason.${item.reason}`)}</li>
    })}</ul>}
  </section>
}
