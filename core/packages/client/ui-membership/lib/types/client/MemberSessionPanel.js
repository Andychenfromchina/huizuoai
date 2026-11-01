import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Manual password drafts stay local and survive correctable authentication failures. */
import { useEffect, useRef, useState } from 'react';
import { MemberConnectionCheck } from "./MemberConnectionCheck.js";
/** Only the Host authenticates and validates account-state. */
export function MemberSessionPanel({ useMembership, memberActions, t }) {
    const session = useMembership(state => state), owner = session.display.identity?.memberId ?? null;
    const [phone, setPhone] = useState(''), [password, setPassword] = useState('');
    const [rememberPassword, setRememberPassword] = useState(false);
    const [unexpectedFailure, setUnexpectedFailure] = useState(false);
    const submitted = useRef(false);
    const available = session.display.status === 'signed_out' || session.display.status === 'error', busy = !!session.busy || !!session.recovery || session.display.status === 'verifying';
    const validPhone = /^1\d{10}$/.test(phone);
    useEffect(() => {
        if (owner !== null || session.error === 'MEMBERSHIP_LOGIN_CANCELLED' || session.cancelStatus === 'requested')
            setPassword('');
    }, [owner, session.error, session.cancelStatus]);
    return _jsxs("section", { className: "member-topup-panel", children: [_jsx("h2", { children: t('member.login') }), _jsx(MemberSessionStatus, { useMembership: useMembership, memberActions: memberActions, t: t, loginFailed: unexpectedFailure }), !owner && _jsxs("form", { className: "member-password-form", onSubmit: event => {
                    event.preventDefault();
                    if (!validPhone || !password.length || busy || !available || submitted.current || !memberActions.loginPassword)
                        return;
                    submitted.current = true;
                    setUnexpectedFailure(false);
                    const login = memberActions.loginPassword;
                    void (async () => { try {
                        await (rememberPassword ? login(phone, password, owner, undefined, true) : login(phone, password, owner));
                    }
                    catch {
                        setUnexpectedFailure(true);
                    }
                    finally {
                        submitted.current = false;
                    } })();
                }, children: [_jsxs("label", { children: [t('member.phone'), _jsx("input", { type: "tel", inputMode: "numeric", autoComplete: "username", maxLength: 11, value: phone, disabled: !available || busy, onChange: event => setPhone(event.target.value) })] }), _jsxs("label", { children: [t('member.password'), _jsx("input", { type: "password", autoComplete: "current-password", value: password, disabled: !available || busy, onChange: event => setPassword(event.target.value) })] }), _jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: rememberPassword, disabled: busy, onChange: event => setRememberPassword(event.target.checked) }), t('member.remember.password')] }), _jsx("button", { type: "submit", className: "primary-button", disabled: !available || busy || !validPhone || !password.length || !memberActions.loginPassword, children: session.busy ? t('member.busy') : t('member.login') })] }), _jsx(RememberedMemberAccounts, { useMembership: useMembership, memberActions: memberActions, t: t, onSelect: () => setPassword('') }), owner && _jsx("button", { type: "button", disabled: busy || !memberActions.logout, onClick: () => void memberActions.logout?.(owner), children: t('member.logout') })] });
}
/** Show only Host-confirmed reasons; general failures do not diagnose a remote network or service. */
export function MemberSessionStatus({ useMembership, memberActions, t, loginFailed = false }) {
    const session = useMembership(state => state), display = session.display;
    if (display.status !== 'authenticated' || !display.identity) {
        const failed = !session.busy && display.status !== 'verifying'
            && session.recovery !== 'checking' && session.recovery !== 'owner_verifying'
            && session.recovery !== 'operation_pending' && session.recovery !== 'operation_checking' && (loginFailed
            || (session.error && session.error !== 'MEMBERSHIP_LOGIN_CANCELLED')
            || session.recovery
            || display.status === 'error' || display.status === 'unavailable');
        return failed ? _jsx("p", { role: "alert", children: t('member.loginFailed') }) : null;
    }
    const account = display.account;
    const next = account?.nextAction;
    return _jsxs("div", { children: [display.sessionPersistence === 'temporary' && _jsx("p", { role: "status", children: t('member.remember.temporary') }), display.passwordStorageStatus && _jsx("p", { role: "status", children: t(`member.remember.${display.passwordStorageStatus}`) }), _jsx(MemberConnectionCheck, { useMembership: useMembership, memberActions: memberActions, t: t }), _jsx("p", { role: "status", children: t('member.session.authenticated') }), account && _jsxs(_Fragment, { children: [_jsx("p", { children: t(`member.state.${account.effectiveStatus}`) }), !account.canLogin && _jsx("p", { children: t('member.memberAccessRestricted') })] }), display.billingRefreshStatus === 'refreshing' && _jsx("p", { role: "status", children: t('member.billingRefresh.refreshing') }), display.billingRefreshStatus === 'failed' && _jsx("p", { role: "status", children: t('member.billingRefresh.failed') }), account?.accessCode === 'MEMBERSHIP_NOT_ACTIVE' && _jsx("p", { children: t('member.membershipInactive') }), (next === 'top_up' || next === 'contact_support' || next === 'await_service' || next === 'await_admin_key_binding') && _jsx("p", { children: t(`member.nextAction.${next}`) }), session.error && session.error !== 'MEMBERSHIP_LOGIN_CANCELLED' && _jsx("p", { role: "alert", children: t(`member.error.${session.error}`) }), _jsx(MemberLoginCancellation, { useMembership: useMembership, memberActions: memberActions, t: t }), session.logout && _jsx("p", { role: "status", children: t(`member.logout.${session.logout.remote}`) }), session.recovery && _jsx("p", { role: "status", children: t(`member.recovery.${session.recovery}`) }), session.recovery && _jsx("button", { type: "button", disabled: (session.recovery === 'checking' || session.recovery === 'operation_checking' || session.recovery === 'operation_unrecoverable') || !memberActions.recheck, onClick: () => void memberActions.recheck?.(), children: t(session.recovery === 'operation_pending' || session.recovery === 'operation_unconfirmed' || session.recovery === 'operation_checking' ? 'member.checkOperation' : 'member.recheckIdentity') })] });
}
/** Only opaque account references and masked metadata enter the shared account chooser. */
export function RememberedMemberAccounts({ useMembership, memberActions, t, loginDisabled = false, acknowledgedLogoutScope, onSelect }) {
    const session = useMembership(state => state), display = session.display, owner = display.identity?.memberId ?? null;
    const accounts = display.rememberedAccounts ?? [], submitted = useRef(false);
    const [pending, setPending] = useState(false), [failed, setFailed] = useState(false);
    const busy = pending || !!session.busy || !!session.recovery || display.status === 'verifying';
    const run = (action) => {
        if (busy || submitted.current)
            return;
        submitted.current = true;
        setPending(true);
        setFailed(false);
        void Promise.resolve().then(action).catch(() => setFailed(true)).finally(() => { submitted.current = false; setPending(false); });
    };
    if (!accounts.length)
        return null;
    return _jsxs("section", { "aria-label": t('member.remember.accounts'), children: [_jsx("p", { children: t('member.remember.accounts') }), accounts.map(account => _jsxs("div", { children: [_jsx("span", { children: account.maskedPhone }), account.needsPassword && _jsx("p", { role: "status", children: t('member.remember.needsPassword') }), (!owner || account.current === false) && _jsx("button", { type: "button", disabled: busy || loginDisabled || account.needsPassword || !memberActions.loginSaved, onClick: () => run(async () => { onSelect?.(); await memberActions.loginSaved(account.id, owner, acknowledgedLogoutScope); }), children: t('member.remember.continue') }), _jsx("button", { type: "button", disabled: busy || !memberActions.forgetSavedAccount, onClick: () => run(() => memberActions.forgetSavedAccount(account.id, owner)), children: t('member.remember.forget') })] }, account.id)), failed && _jsx("p", { role: "alert", children: t(owner ? 'member.error.MEMBERSHIP_SESSION_UNAVAILABLE' : 'member.loginFailed') })] });
}
/** All login surfaces consume the same cancellation presentation; no ref enters React. */
export function MemberLoginCancellation({ useMembership, memberActions, t }) {
    const session = useMembership(state => state);
    const cancelled = session.error === 'MEMBERSHIP_LOGIN_CANCELLED';
    if (!session.loginPending && !cancelled)
        return null;
    return _jsxs("div", { children: [session.loginPending && _jsxs(_Fragment, { children: [_jsx("button", { type: "button", disabled: session.cancelBusy || session.cancelStatus === 'requested' || session.cancelStatus === 'settled' || !memberActions.cancelLogin, onClick: () => void memberActions.cancelLogin?.(), children: t(session.cancelStatus === 'requesting' ? 'member.cancel.requesting' : 'member.cancel.action') }), _jsx("p", { role: "status", children: t('member.cancel.closeHint') })] }), cancelled && _jsx("p", { role: "status", children: t('member.error.MEMBERSHIP_LOGIN_CANCELLED') }), session.cancelStatus && _jsx("p", { role: "status", children: t(`member.cancel.${session.cancelStatus}`) }), session.loginPending && !memberActions.cancelLogin && _jsx("p", { role: "status", children: t('member.cancel.unsupported') }), (cancelled || session.cancelStatus === 'requested') && _jsx("p", { children: t('member.cancel.remoteHint') })] });
}
//# sourceMappingURL=MemberSessionPanel.js.map