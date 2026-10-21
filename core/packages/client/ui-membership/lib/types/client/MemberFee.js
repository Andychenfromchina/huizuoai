import { jsx as _jsx } from "react/jsx-runtime";
/** Read-only entry at the actual completed-turn slot; never a fabricated fee total. */
import { useEffect } from 'react';
import css from './MemberAccount.module.css';
/** The framework supplies viewed session and original turn-start; missing anchors stay unavailable. */
export function MemberFee({ sessionId, turn, useMembership, openTurn, closeTurn, t }) {
    const display = useMembership(state => state.display);
    const seq = turn.start?.seq;
    useEffect(() => () => { if (seq !== undefined)
        closeTurn({ sessionId, turnStartSeq: seq }); }, [sessionId, seq, closeTurn]);
    if (display.status !== 'authenticated' || !display.identity || seq === undefined)
        return _jsx("span", { className: css.fee, children: t('member.feeUnavailable') });
    const identity = { memberId: display.identity.memberId, revision: display.revision };
    return _jsx("button", { className: css.fee, type: "button", onClick: () => openTurn({ sessionId, turnStartSeq: seq }, identity), children: t('member.turnRequests') });
}
//# sourceMappingURL=MemberFee.js.map