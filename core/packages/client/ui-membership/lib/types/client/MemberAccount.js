import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/** Native account popup and five-page member surface, retaining the chat workspace. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MenuSurface, useAnchoredPosition, IconChevronUpOutlineRegular, IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './MemberAccount.module.css';
/** Reset private interaction state on an authoritative member change.
 * @param props - Safe display fields and callbacks.
 * @returns Account controls isolated to one identity.
 */
export function MemberAccount(props) {
    const session = props.useMembership(state => state);
    return _jsxs(_Fragment, { children: [_jsx(AccountBody, { ...props, display: session.display, status: session.display.status }, session.display.identity?.memberId ?? 'unavailable'), _jsx("span", { className: css.statusNote, role: "status", children: session.logout?.remote === 'unconfirmed' ? props.t('member.logoutUnconfirmed') : session.error ? props.t(`member.error.${session.error}`) : '' })] });
}
function AccountBody({ wide, display, memberActions, useStore, actions, renderNativeActions, t, openPanel, status }) {
    const { identity, availableCny } = display;
    const view = useStore(state => state);
    const owner = identity?.memberId ?? null;
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState(false);
    const alive = useRef(true);
    const locked = useRef(false);
    const trigger = useRef(null);
    const popup = useRef(null);
    const previousPage = useRef(view.page);
    useLayoutEffect(() => {
        if (previousPage.current && !view.page)
            trigger.current?.focus();
        previousPage.current = view.page;
    }, [view.page]);
    const position = useAnchoredPosition({ open, anchorRef: trigger, panelRef: popup, side: 'top', gap: 8, margin: 12 });
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    useLayoutEffect(() => { if (view.owner !== owner)
        actions.close(); }, [owner, view.owner, actions]);
    useLayoutEffect(() => {
        if (!open)
            return;
        popup.current?.querySelector('button:not(:disabled)')?.focus();
        const outside = (event) => {
            if (!popup.current?.contains(event.target) && !trigger.current?.contains(event.target))
                setOpen(false);
        };
        const escape = (event) => {
            if (event.key === 'Escape') {
                event.stopPropagation();
                setOpen(false);
                trigger.current?.focus();
            }
        };
        document.addEventListener('pointerdown', outside);
        popup.current?.addEventListener('keydown', escape);
        const panel = popup.current;
        return () => { document.removeEventListener('pointerdown', outside); panel?.removeEventListener('keydown', escape); };
    }, [open]);
    function navigate(next) { setOpen(false); setError(false); actions.open(next, owner); openPanel(); }
    async function logout() {
        const action = memberActions.logout;
        if (!identity || !action || locked.current)
            return;
        locked.current = true;
        setBusy(true);
        setError(false);
        try {
            await action(identity.memberId);
            if (alive.current) {
                setOpen(false);
                actions.close();
            }
        }
        catch {
            if (alive.current)
                setError(true);
        }
        finally {
            if (alive.current) {
                locked.current = false;
                setBusy(false);
            }
        }
    }
    return _jsxs(_Fragment, { children: [_jsxs("button", { ref: trigger, type: "button", className: css.trigger, "aria-label": t('member.accountMenu'), "aria-expanded": open, onClick: () => setOpen(value => !value), children: [_jsx(AccountStar, {}), wide && _jsxs(_Fragment, { children: [_jsx("span", { children: identity ? identity.maskedPhone.slice(-4) : t(status === 'signed_out' ? 'member.goLogin' : 'member.unknownIdentity') }), _jsx(IconChevronUpOutlineRegular, {})] })] }), createPortal(_jsxs(MenuSurface, { ref: popup, className: `${css.popup} ${!open ? css.popupClosed : ''}`, style: { ...position, visibility: open ? 'visible' : 'hidden' }, role: open ? 'group' : undefined, "aria-label": open ? t('member.menuTitle') : undefined, onBlur: event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current)
                    setOpen(false); }, children: [_jsxs("div", { className: css.identity, children: [_jsx("span", { className: css.avatar, children: _jsx(AccountStar, {}) }), _jsxs("div", { children: [_jsx("strong", { children: identity?.maskedPhone ?? t('member.unknownIdentity') }), _jsx("span", { children: t('member.accountBrand') })] })] }), !identity && _jsx("button", { type: "button", className: css.row, onClick: () => navigate('account'), children: t(status === 'signed_out' ? 'member.goLogin' : 'member.account') }), _jsx("div", { className: css.balanceRow, children: _jsxs("button", { type: "button", className: css.row, onClick: () => navigate('overview'), children: [_jsxs("svg", { width: "20", height: "20", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: [_jsx("path", { d: "M4 6V4l14-2v4M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" }), _jsx("path", { d: "M21 11h-5a2 2 0 0 0 0 4h5" })] }), _jsx("span", { className: css.label, children: t('member.balanceAndLedger') }), _jsx("strong", { className: css.amount, children: identity && availableCny !== null ? `¥${availableCny}` : t('member.unavailable') }), _jsx(IconChevronRightOutlineRegular, {})] }) }), _jsx("div", { className: css.nativeActions, "aria-label": t('member.nativeActions'), onClick: () => setOpen(false), children: renderNativeActions(open) }), _jsxs("button", { type: "button", className: css.row, onClick: () => navigate('help'), children: [_jsxs("svg", { width: "20", height: "20", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: [_jsx("circle", { cx: "12", cy: "12", r: "10" }), _jsx("circle", { cx: "12", cy: "12", r: "5" }), _jsx("path", { d: "m5 5 3.5 3.5m7 7L19 19M5 19l3.5-3.5m7-7L19 5" })] }), _jsx("span", { className: css.label, children: t('member.help') }), _jsx(IconChevronRightOutlineRegular, {})] }), identity && _jsx("div", { className: css.logoutRow, children: _jsxs("button", { type: "button", className: css.row, disabled: !memberActions.logout || busy, "aria-busy": busy, onClick: () => void logout(), children: [_jsx("svg", { width: "20", height: "20", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: _jsx("path", { d: "M10 4H4v16h6m4-13 5 5-5 5m-6-5h13" }) }), _jsx("span", { children: t('member.logout') })] }) }), error && _jsx("p", { role: "alert", children: t('member.failed') })] }), document.body)] });
}
function AccountStar() { return _jsx("svg", { width: "24", height: "24", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: _jsx("path", { d: "m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3l-5.6 2.9 1.1-6.2L3 9.6l6.2-.9Z" }) }); }
//# sourceMappingURL=MemberAccount.js.map