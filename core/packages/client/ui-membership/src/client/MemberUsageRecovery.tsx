import { useEffect, useRef, useState } from 'react'
import type { MemberSurfaceProps } from './membership.ts'
import type { UsageRecoveryFeedback } from './session-display.ts'

type Props = Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>
/** Explicit reporting feedback; unmount and identity changes discard both success and failure. */
export function MemberUsageRecovery({ useMembership, memberActions, t }: Props) {
  const session = useMembership(value => value), display = session.display
  const owner = display.status === 'authenticated' ? display.identity?.memberId : undefined
  const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange
  const [feedback, setFeedback] = useState<{ display: typeof display; kind: UsageRecoveryFeedback | 'waiting' } | null>(null)
  const generation = useRef(0), locked = useRef(false)
  const current = useRef({ display, allowed })
  current.current = { display, allowed }
  useEffect(() => {
    generation.current++; locked.current = false; setFeedback(null)
    return () => { generation.current++; locked.current = false }
  }, [display, allowed])
  const recover = async () => {
    if (!allowed || !owner || !memberActions.recoverUsage || locked.current || session.usageRecoveryPending) return
    const ticket = ++generation.current
    locked.current = true
    setFeedback({ display, kind: 'waiting' })
    let kind: UsageRecoveryFeedback
    try { kind = await memberActions.recoverUsage(owner, display.revision) }
    catch { kind = 'failed' }
    if (ticket !== generation.current || current.current.display !== display || !current.current.allowed) return
    locked.current = false
    setFeedback(kind === 'stale' ? null : { display, kind })
  }
  const kind = feedback?.display === display && allowed ? feedback.kind : null
  const pending = session.usageRecoveryPending || kind === 'waiting'
  return <section aria-label={t('member.usageRecovery.action')}>
    <button type="button" disabled={!allowed || !memberActions.recoverUsage || pending} onClick={() => void recover()}>{t('member.usageRecovery.action')}</button>
    <p>{t('member.usageRecovery.hint')}</p>
    {!allowed && <p role="status">{t('member.usageRecovery.loginRequired')}</p>}
    {!memberActions.recoverUsage && <p role="status">{t('member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE')}</p>}
    {kind === 'timeout' ? <p role="status">{t('member.usageRecovery.timeout')}</p>
      : pending ? <p role="status">{t('member.usageRecovery.pending')}</p>
        : kind === 'attempted' ? <p role="status">{t('member.usageRecovery.attempted')}</p>
          : kind === 'unavailable' || kind === 'failed' ? <p role="alert">{t(kind === 'unavailable' ? 'member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE' : 'member.error.MEMBERSHIP_USAGE_RECOVERY_FAILED')}</p> : null}
  </section>
}
