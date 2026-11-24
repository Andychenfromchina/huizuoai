/** Read-only entry at the actual completed-turn slot; never a fabricated fee total. */
import type { MemberFeeProps } from './membership.ts'
import css from './MemberAccount.module.css'

/** The membership panel owns the selected query after navigation unmounts this entry. */
export function MemberFee({ sessionId, turn, useMembership, openTurn, t }: MemberFeeProps) {
  const display=useMembership(state=>state.display)
  const seq=turn.start?.seq
  if(display.status!=='authenticated'||!display.identity||seq===undefined)return <span className={css.fee}>{t('member.feeUnavailable')}</span>
  const identity={memberId:display.identity.memberId,revision:display.revision}
  return <button className={css.fee} type="button" onClick={()=>openTurn({sessionId,turnStartSeq:seq},identity)}>{t('member.turnRequests')}</button>
}
