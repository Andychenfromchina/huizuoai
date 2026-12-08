/** Read-only entry at the actual completed-turn slot; never a fabricated fee total. */
import type { MemberFeeProps } from './membership.ts'
import css from './MemberAccount.module.css'
import { normalizeTurnFocus } from './turn-request-focus.ts'

/** The membership panel owns the selected query after navigation unmounts this entry. */
export function MemberFee({ sessionId, turn, useMembership, openTurn, t }: MemberFeeProps) {
  const display=useMembership(state=>state.display)
  const seq=turn.start?.seq
  if(display.status!=='authenticated'||!display.identity||seq===undefined)return <span className={css.fee}>{t('member.feeUnavailable')}</span>
  const identity={ memberId:display.identity.memberId,revision:display.revision }
  const reason = turn.end?.data.reason
  const failure = reason?.kind === 'error' ? reason.error : undefined
  const checkOriginal = failure !== undefined
    && ['MEMBERSHIP_API_FAILED', 'PROXY_DISPATCH_UNKNOWN', 'TRANSPORT', 'TIMEOUT'].includes(failure.code)
  // 错误卡带入原号、失败步与身份修订：首开即选中那一笔，不再按字典序取第一笔。
  const stepSeq = turn.steps.at(-1)?.start?.seq
  const focus = normalizeTurnFocus({
    requestId: failure?.requestId, sessionId, turnStartSeq: seq,
    ...(stepSeq === undefined ? {} : { stepSeq }),
    identityRevision: display.revision,
  })
  return <button className={css.fee} type="button" onClick={() => { openTurn({ sessionId, turnStartSeq: seq }, identity, focus) }}>
    {t(checkOriginal ? 'member.checkOriginalRequest' : 'member.turnRequests')}
  </button>
}
