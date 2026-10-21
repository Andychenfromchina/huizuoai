import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Guest presentation consumes only the existing Host-verified membership display. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Modal, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { MemberLoginCancellation } from "./MemberSessionPanel.js";
import { MemberConnectionCheck } from "./MemberConnectionCheck.js";
import { MemberBrandMark } from "./MemberSurface.js";
import { priorLogoutRecoveryScope } from "./session-display.js";
import css from './MemberLogin.module.css';
/** Keep same-owner drafts mounted; switch only after the shared mirror completed workspace rebinding. */
export function MemberAccess(props) {
    const session = props.useMembership(state => state);
    const display = session.display;
    const verifiedOwner = display.status === 'authenticated' ? display.identity?.memberId ?? null : null;
    const [owner, setOwner] = useState(verifiedOwner);
    useLayoutEffect(() => {
        if (verifiedOwner !== null && !session.observedIdentityChange && !session.recovery && !session.busy)
            setOwner(verifiedOwner);
    }, [verifiedOwner, session.observedIdentityChange, session.recovery, session.busy]);
    const unlocked = !session.recovery && !session.busy && owner !== null && owner === verifiedOwner && !session.observedIdentityChange;
    const retained = useRef(null);
    useLayoutEffect(() => { retained.current?.toggleAttribute('inert', !unlocked); }, [unlocked, owner]);
    return _jsxs("div", { className: css.access, children: [owner !== null && _jsx("div", { ref: retained, hidden: !unlocked, "aria-hidden": !unlocked || undefined, className: css.retained, children: props.children }, owner), !unlocked && (verifiedOwner !== null && owner !== null
                ? _jsxs("div", { className: css.switching, role: "status", children: [_jsx(MemberBrandMark, { size: 56 }), _jsx("p", { children: props.t('member.entry.switchPending') })] })
                : _jsx(MemberLoginWorkspace, { ...props }))] });
}
/** A guest workspace contains no business controls or prior account content. */
export function MemberLoginWorkspace(props) {
    const { t, useMembership } = props;
    const session = useMembership(state => state);
    const [open, setOpen] = useState(false);
    const trigger = useRef(null);
    const guest = useRef(null);
    useLayoutEffect(() => {
        // Native inert removes the entire backdrop from pointer and keyboard navigation.
        guest.current?.toggleAttribute('inert', open);
    }, [open]);
    const close = () => { setOpen(false); queueMicrotask(() => trigger.current?.focus()); };
    return _jsxs(_Fragment, { children: [_jsxs("div", { className: css.workspace, ref: guest, "aria-hidden": open || undefined, children: [_jsxs("aside", { className: css.sidebar, children: [_jsxs("div", { className: css.brand, children: [_jsx(MemberBrandMark, { size: 48 }), _jsx("strong", { children: t('member.brand') })] }), _jsxs("button", { type: "button", disabled: true, className: css.newTask, children: ["\uFF0B ", t('member.entry.newTask')] }), _jsx("p", { children: t('member.entry.workspaces') }), _jsxs("div", { className: css.emptyWorkspace, children: [_jsx(IconFolderOpenOutlineRegular, { size: 24 }), t('member.entry.workspaceAfterLogin')] }), _jsx("button", { ref: trigger, type: "button", className: css.primary, onClick: () => setOpen(true), children: t('member.entry.goLogin') })] }), _jsxs("main", { className: css.main, children: [_jsxs("div", { className: css.welcome, children: [_jsx(MemberBrandMark, { size: 56 }), _jsx("h1", { children: t('member.entry.headline') })] }), _jsx("span", { className: css.badge, children: t('member.entry.workbench') }), _jsxs("div", { className: css.composer, "aria-disabled": "true", children: [_jsxs("p", { children: [_jsxs("svg", { width: "18", height: "20", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", "aria-hidden": "true", children: [_jsx("rect", { x: "5", y: "10", width: "14", height: "11", rx: "2" }), _jsx("path", { d: "M8 10V6a4 4 0 0 1 8 0v4" })] }), " ", t('member.entry.composer')] }), _jsxs("div", { children: [_jsx("button", { type: "button", disabled: true, "aria-label": t('member.entry.attachment'), children: "\uFF0B" }), _jsx("button", { type: "button", disabled: true, "aria-label": t('member.entry.send'), children: "\u2191" })] })] }), _jsx("p", { className: css.hint, role: "status", children: t(session.display.status === 'signed_out' ? 'member.entry.loginHint' : session.display.status === 'verifying' ? 'member.entry.restoring' : 'member.entry.connectionUnknown') }), _jsx(MemberLoginCancellation, { ...props }), session.recovery && _jsx("p", { className: css.hint, role: "status", children: t(`member.recovery.${session.recovery}`) }), (session.recovery || session.display.status === 'error' || session.display.status === 'unavailable') && props.memberActions.recheck && _jsx("button", { type: "button", className: css.retry, disabled: (session.recovery === 'checking' || session.recovery === 'operation_checking' || session.recovery === 'operation_unrecoverable'), onClick: () => void props.memberActions.recheck?.(), children: t(session.recovery === 'operation_pending' || session.recovery === 'operation_unconfirmed' || session.recovery === 'operation_checking' ? 'member.checkOperation' : 'member.recheckIdentity') }), (session.display.status === 'error' || session.display.status === 'unavailable') && _jsx(MemberConnectionCheck, { ...props }), session.display.status === 'signed_out' && session.display.reason && _jsx("p", { className: css.hint, children: t(`member.sessionReason.${session.display.reason}`) })] })] }), open && _jsx(MemberLoginDialog, { ...props, onClose: close })] });
}
/** Password entry is local and discarded on close, tab change, identity change and submit. */
export function MemberLoginDialog({ useMembership, memberActions, t, onClose }) {
    const session = useMembership(state => state);
    const [tab, setTab] = useState('login');
    const [phone, setPhone] = useState(''), [password, setPassword] = useState('');
    const [shown, setShown] = useState(false), [agreed, setAgreed] = useState(false);
    const [unexpectedFailure, setUnexpectedFailure] = useState(false);
    const [acknowledgedSnapshot, setAcknowledgedSnapshot] = useState();
    const [legal, setLegal] = useState(null);
    const body = useRef(null);
    const submitted = useRef(false);
    const recoveryScope = priorLogoutRecoveryScope(session);
    const confirmationRequired = recoveryScope !== undefined && acknowledgedSnapshot !== session;
    const busy = !!session.busy || !!session.recovery || session.display.status === 'verifying' || confirmationRequired;
    const available = session.display.status === 'signed_out' || session.display.status === 'error';
    useEffect(() => { setPassword(''); setShown(false); }, [session.display.revision, session.display.status]);
    useEffect(() => {
        if (session.display.status === 'authenticated' && session.display.identity)
            onClose();
    }, [session.display.status, session.display.identity, onClose]);
    useLayoutEffect(() => {
        const root = body.current;
        if (!root)
            return;
        const focusables = () => [...root.querySelectorAll('button:not(:disabled), input:not(:disabled), [tabindex="0"]')];
        const first = () => focusables()[0]?.focus();
        first();
        const focus = (event) => { if (event.target instanceof Node && !root.contains(event.target))
            first(); };
        const key = (event) => {
            if (event.key !== 'Tab')
                return;
            const items = focusables(), index = items.indexOf(document.activeElement);
            if (event.shiftKey && index <= 0) {
                event.preventDefault();
                items.at(-1)?.focus();
            }
            else if (!event.shiftKey && (index < 0 || index === items.length - 1)) {
                event.preventDefault();
                first();
            }
        };
        document.addEventListener('focusin', focus);
        root.addEventListener('keydown', key);
        return () => { document.removeEventListener('focusin', focus); root.removeEventListener('keydown', key); };
    }, []);
    const select = (next) => { setTab(next); setPassword(''); setShown(false); setLegal(null); setAcknowledgedSnapshot(undefined); };
    return _jsx(Modal, { open: true, headless: true, title: t('member.entry.welcome'), onClose: onClose, className: css.modal, children: _jsxs("div", { ref: body, className: css.dialog, children: [_jsx("button", { type: "button", className: css.close, "aria-label": t('member.entry.close'), onClick: onClose, children: "\u00D7" }), _jsxs("header", { children: [_jsx(MemberBrandMark, { size: 64 }), _jsx("h2", { children: t('member.entry.welcome') }), _jsx("p", { children: t('member.entry.subtitle') })] }), _jsx("div", { role: "tablist", "aria-label": t('member.entry.accountAccess'), className: css.tabs, children: ['login', 'register'].map(id => _jsx("button", { type: "button", id: `member-${id}-tab`, role: "tab", "aria-selected": tab === id, "aria-controls": "member-login-panel", tabIndex: tab === id ? 0 : -1, onClick: () => select(id), onKeyDown: event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                            event.preventDefault();
                            const next = id === 'login' ? 'register' : 'login';
                            select(next);
                            document.getElementById(`member-${next}-tab`)?.focus();
                        } }, children: t(`member.entry.${id}`) }, id)) }), _jsx(MemberLoginCancellation, { useMembership: useMembership, memberActions: memberActions, t: t }), _jsx("div", { role: "tabpanel", id: "member-login-panel", "aria-labelledby": `member-${tab}-tab`, children: tab === 'register' ? _jsxs("div", { className: css.register, children: [_jsx("p", { role: "status", children: t('member.entry.registrationUnavailable') }), _jsx("button", { type: "button", className: css.primary, onClick: () => select('login'), children: t('member.entry.existingLogin') })] }) : _jsxs("form", { onSubmit: event => {
                            event.preventDefault();
                            if (!available || busy || submitted.current || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword)
                                return;
                            submitted.current = true;
                            setUnexpectedFailure(false);
                            const entered = password, acknowledged = acknowledgedSnapshot === session ? recoveryScope : undefined;
                            setPassword('');
                            setShown(false);
                            setAcknowledgedSnapshot(undefined);
                            const result = acknowledged === undefined ? memberActions.loginPassword(phone, entered, null)
                                : memberActions.loginPassword(phone, entered, null, acknowledged);
                            void result.catch(() => { setUnexpectedFailure(true); }).finally(() => { submitted.current = false; });
                        }, children: [recoveryScope !== undefined && _jsxs("div", { className: css.note, role: "status", children: [_jsx("p", { children: t('member.priorLogout.explanation') }), confirmationRequired
                                        ? _jsx("button", { type: "button", className: css.primary, onClick: () => {
                                                setAcknowledgedSnapshot(session);
                                                setPassword('');
                                                setShown(false);
                                            }, children: t('member.priorLogout.confirm') })
                                        : _jsx("p", { children: t('member.priorLogout.ready') })] }), _jsx("label", { className: css.label, htmlFor: "member-login-phone", children: t('member.phone') }), _jsxs("div", { className: css.input, children: [_jsx("span", { "aria-label": t('member.entry.phoneRegion'), children: "+86" }), _jsx("input", { id: "member-login-phone", type: "tel", inputMode: "numeric", autoComplete: "username", maxLength: 11, placeholder: t('member.entry.phonePlaceholder'), value: phone, disabled: !available || busy, onChange: event => { setPhone(event.target.value); setPassword(''); } })] }), _jsx("label", { className: css.label, htmlFor: "member-login-password", children: t('member.password') }), _jsxs("div", { className: css.input, children: [_jsx("input", { id: "member-login-password", type: shown ? 'text' : 'password', autoComplete: "current-password", placeholder: t('member.entry.passwordPlaceholder'), value: password, disabled: !available || busy, onChange: event => setPassword(event.target.value) }), _jsx("button", { type: "button", "aria-label": t(shown ? 'member.entry.hidePassword' : 'member.entry.showPassword'), "aria-pressed": shown, disabled: busy, onClick: () => setShown(!shown), children: _jsxs("svg", { width: "24", height: "24", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.7", "aria-hidden": "true", children: [_jsx("path", { d: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" }), _jsx("circle", { cx: "12", cy: "12", r: "3" })] }) })] }), _jsxs("div", { className: css.agreement, children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", checked: agreed, disabled: busy, onChange: event => setAgreed(event.target.checked) }), t('member.entry.agreement')] }), _jsx("button", { type: "button", onClick: () => setLegal('terms'), children: t('member.entry.terms') }), _jsx("button", { type: "button", onClick: () => setLegal('privacy'), children: t('member.privacy') })] }), legal && _jsx("p", { role: "status", className: css.note, children: t('member.entry.legalUnavailable') }), unexpectedFailure && _jsx("p", { role: "alert", className: css.note, children: t('member.error.MEMBERSHIP_SESSION_UNAVAILABLE') }), session.recovery && _jsxs(_Fragment, { children: [_jsx("p", { role: "status", className: css.note, children: t(`member.recovery.${session.recovery}`) }), _jsx("button", { type: "button", disabled: (session.recovery === 'checking' || session.recovery === 'operation_checking' || session.recovery === 'operation_unrecoverable') || !memberActions.recheck, onClick: () => void memberActions.recheck?.(), children: t(session.recovery === 'operation_pending' || session.recovery === 'operation_unconfirmed' || session.recovery === 'operation_checking' ? 'member.checkOperation' : 'member.recheckIdentity') })] }), session.error && session.error !== 'MEMBERSHIP_LOGIN_CANCELLED' && _jsx("p", { role: "alert", className: css.note, children: t(`member.error.${session.error}`) }), (!available || !memberActions.loginPassword) && _jsx("p", { role: "status", className: css.note, children: t(session.busy ? 'member.entry.restoring' : 'member.entry.connectionUnknown') }), _jsx("button", { type: "submit", className: css.primary, disabled: !available || busy || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword, children: t(session.busy ? 'member.busy' : 'member.entry.login') })] }) })] }) });
}
//# sourceMappingURL=MemberLogin.js.map