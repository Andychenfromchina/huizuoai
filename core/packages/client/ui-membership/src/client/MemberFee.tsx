/** Read-only entry at the actual completed-turn slot; never a fabricated fee total. */
import { useEffect } from 'react'
import type { MemberFeeProps } from './membership.ts'
import css from './MemberAccount.module.css'

/** The framework supplies viewed session and original turn-start; missing anchors stay unavailable. */
export function MemberFee({ sessionId, turn, useMembership, openTurn, closeTurn, t }: MemberFeeProps) {
  const display=useMembership(state=>state.display)
  const seq=turn.start?.seq
  useEffect(()=>()=>{if(seq!==undefined)closeTurn({sessionId,turnStartSeq:seq})},[sessionId,seq,closeTurn])
  if(display.status!=='authenticated'||!display.identity||seq===undefined)return <span className={css.fee}>{t('member.feeUnavailable')}</span>
  const identity={memberId:display.identity.memberId,revision:display.revision}
  return <button className={css.fee} type="button" onClick={()=>openTurn({sessionId,turnStartSeq:seq},identity)}>{t('member.turnRequests')}</button>
}
