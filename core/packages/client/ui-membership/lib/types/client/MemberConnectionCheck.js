import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useRef, useState } from 'react';
/** Local read feedback only: never publish an identity or change a business task. */
export function MemberConnectionCheck({ useMembership, memberActions, t }) {
    const session = useMembership(s => s);
    const owner = session.display.status === 'authenticated' ? session.display.identity?.memberId ?? null : null;
    const revision = session.display.revision;
    const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange;
    const [state, setState] = useState({ kind: 'idle' });
    const current = useRef({ owner, revision, allowed, display: session.display });
    current.current = { owner, revision, allowed, display: session.display };
    const generation = useRef(0);
    const finishWait = useRef(null);
    const invalidate = () => { generation.current++; finishWait.current?.(); finishWait.current = null; };
    useEffect(() => { invalidate(); setState({ kind: 'idle' }); return invalidate; }, [session.display, allowed]);
    const check = async () => {
        if (!allowed || !owner || !memberActions.checkConnection || finishWait.current)
            return;
        const capturedDisplay = session.display;
        const ticket = ++generation.current;
        setState({ kind: 'checking' });
        const result = await new Promise(resolve => {
            const finish = (value) => { clearTimeout(timer); resolve(value); };
            const timer = setTimeout(() => finish(), 15_000);
            finishWait.current = () => finish();
            try {
                void memberActions.checkConnection(owner, revision).then(finish, () => finish());
            }
            catch {
                finish();
            }
        });
        if (generation.current !== ticket || current.current.display !== capturedDisplay || current.current.owner !== owner || current.current.revision !== revision || !current.current.allowed)
            return;
        finishWait.current = null;
        if (!result?.ok) {
            const reason = result && result.error.code === 'membership/rejected' ? result.error.details.reason : null;
            const failure = reason === 'MEMBERSHIP_LOGIN_REQUIRED' ? 'login' : reason === 'MEMBERSHIP_READ_SESSION_CHANGED' || reason === 'MEMBERSHIP_SESSION_CHANGED' ? 'changed' : undefined;
            setState({ kind: 'failed', ...(failure ? { failure } : {}) });
            return;
        }
        const value = result.value;
        const reasons = ['MEMBERSHIP_LOGIN_REQUIRED', 'MEMBERSHIP_LOGIN_DENIED', 'MEMBERSHIP_READ_FAILED', 'MEMBERSHIP_READ_CONTRACT_INVALID', 'MEMBERSHIP_READ_TIMEOUT'];
        if (!value || value.memberId !== owner || value.revision !== revision || !value.checks || !['identity', 'wallet', 'accountState'].every(key => {
            const item = value.checks[key];
            return item && (item.status === 'failed' ? reasons.includes(item.reason) : (item.status === 'verified' || item.status === 'not_run') && item.reason === null);
        })) {
            setState({ kind: 'failed' });
            return;
        }
        setState({ kind: 'done', result: result.value });
    };
    return _jsxs("section", { "aria-label": t('member.connection.title'), children: [_jsx("button", { type: "button", disabled: !allowed || !memberActions.checkConnection || state.kind === 'checking', onClick: () => void check(), children: t('member.connection.check') }), state.kind === 'checking' && _jsx("button", { type: "button", onClick: () => { invalidate(); setState({ kind: 'cancelled' }); }, children: t('member.connection.cancel') }), _jsx("p", { children: t('member.connection.hint') }), !allowed && _jsx("p", { role: "status", children: t('member.connection.loginRequired') }), state.kind !== 'idle' && state.kind !== 'done' && _jsx("p", { role: "status", children: t(`member.connection.${state.kind}`) }), state.kind === 'failed' && state.failure && _jsx("p", { role: "status", children: t(`member.connection.${state.failure}`) }), state.kind === 'done' && _jsx("ul", { "aria-label": t('member.connection.results'), children: ['identity', 'wallet', 'accountState'].map(key => {
                    const item = state.result.checks[key];
                    return _jsxs("li", { children: [t(`member.connection.${key}`), "\uFF1A", t(item.status === 'failed' ? 'member.connection.failedResult' : `member.connection.${item.status}`), item.reason && ' · ' + t(`member.connection.reason.${item.reason}`)] }, key);
                }) })] });
}
//# sourceMappingURL=MemberConnectionCheck.js.map