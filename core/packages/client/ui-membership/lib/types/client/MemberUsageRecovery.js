import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
/** Explicit reporting feedback; unmount and identity changes discard both success and failure. */
export function MemberUsageRecovery({ useMembership, memberActions, t }) {
    const session = useMembership(value => value), display = session.display;
    const owner = display.status === 'authenticated' ? display.identity?.memberId : undefined;
    const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange;
    const [feedback, setFeedback] = useState(null);
    const generation = useRef(0), locked = useRef(false);
    const current = useRef({ display, allowed });
    current.current = { display, allowed };
    useEffect(() => {
        generation.current++;
        locked.current = false;
        setFeedback(null);
        return () => { generation.current++; locked.current = false; };
    }, [display, allowed]);
    const recover = async () => {
        if (!allowed || !owner || !memberActions.recoverUsage || locked.current || session.usageRecoveryPending)
            return;
        const ticket = ++generation.current;
        locked.current = true;
        setFeedback({ display, kind: 'waiting' });
        let kind;
        try {
            kind = await memberActions.recoverUsage(owner, display.revision);
        }
        catch {
            kind = 'failed';
        }
        if (ticket !== generation.current || current.current.display !== display || !current.current.allowed)
            return;
        locked.current = false;
        setFeedback(kind === 'stale' ? null : { display, kind });
    };
    const kind = feedback?.display === display && allowed ? feedback.kind : null;
    const pending = session.usageRecoveryPending || kind === 'waiting';
    return _jsxs("section", { "aria-label": t('member.usageRecovery.action'), children: [_jsx("button", { type: "button", disabled: !allowed || !memberActions.recoverUsage || pending, onClick: () => void recover(), children: t('member.usageRecovery.action') }), _jsx("p", { children: t('member.usageRecovery.hint') }), !allowed && _jsx("p", { role: "status", children: t('member.usageRecovery.loginRequired') }), !memberActions.recoverUsage && _jsx("p", { role: "status", children: t('member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE') }), kind === 'timeout' ? _jsx("p", { role: "status", children: t('member.usageRecovery.timeout') })
                : pending ? _jsx("p", { role: "status", children: t('member.usageRecovery.pending') })
                    : kind === 'attempted' ? _jsx("p", { role: "status", children: t('member.usageRecovery.attempted') })
                        : kind === 'unavailable' || kind === 'failed' ? _jsx("p", { role: "alert", children: t(kind === 'unavailable' ? 'member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE' : 'member.error.MEMBERSHIP_USAGE_RECOVERY_FAILED') }) : null] });
}
//# sourceMappingURL=MemberUsageRecovery.js.map