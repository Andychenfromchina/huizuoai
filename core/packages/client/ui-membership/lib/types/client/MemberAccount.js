import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/** Native account popup and five-page member surface, retaining the chat workspace. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MenuSurface, useAnchoredPosition, IconChevronUpOutlineRegular, IconChevronRightOutlineRegular, IconUserOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import { HuizuoLogo } from '@deepseek-ai/dsh-client-ui-sidebar/client';
import css from './MemberAccount.module.css';
/** Reset private interaction state on an authoritative member change.
 * @param props - Safe display fields and callbacks.
 * @returns Account controls isolated to one identity.
 */
export function MemberAccount(props) {
    const session = props.useMembership(state => state);
    return _jsxs(_Fragment, { children: [_jsx(AccountBody, { ...props, display: session.display, status: session.display.status }, session.display.identity?.memberId ?? 'unavailable'), _jsx("span", { className: css.statusNote, role: "status", children: session.logout?.remote === 'unconfirmed' ? props.t('member.logoutUnconfirmed') : session.error ? props.t(`member.error.${session.error}`) : '' })] });
}
function AccountBody({ wide, display, memberActions, useStore, actions, renderNativeActions, t, openPanel, openBusinessPanel }) {
    const { identity, availableCny } = display;
    const phoneSuffix = identity?.maskedPhone.match(/^\d{3}\*{4}(\d{4})$/)?.[1];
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
    function navigate(next) {
        if (!openPanel(next))
            return;
        setOpen(false);
        setError(false);
    }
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
    return _jsxs(_Fragment, { children: [_jsxs("button", { ref: trigger, type: "button", className: css.trigger, "aria-label": t('member.accountMenu'), "aria-expanded": open, onClick: () => setOpen(value => !value), children: [_jsx(HuizuoLogo, { size: 24 }), wide && _jsxs(_Fragment, { children: [_jsx("span", { className: css.triggerLabel, children: phoneSuffix ?? t('member.accountBrand') }), _jsx(IconChevronUpOutlineRegular, {})] })] }), createPortal(_jsxs(MenuSurface, { ref: popup, className: `${css.popup} ${!open ? css.popupClosed : ''}`, style: { ...position, visibility: open ? 'visible' : 'hidden' }, role: open ? 'group' : undefined, "aria-label": open ? t('member.menuTitle') : undefined, onBlur: event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current)
                    setOpen(false); }, children: [_jsxs("div", { className: css.identity, children: [_jsx(HuizuoLogo, { size: 24 }), _jsx("span", { children: identity?.maskedPhone ?? t('member.unknownIdentity') })] }), _jsx("div", { className: css.balanceRow, children: _jsxs("button", { type: "button", className: css.row, onClick: () => navigate('overview'), children: [_jsxs("svg", { width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: [_jsx("path", { d: "M4 6V4l14-2v4M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" }), _jsx("path", { d: "M21 11h-5a2 2 0 0 0 0 4h5" })] }), _jsx("span", { className: css.label, children: t('member.balanceAndLedger') }), _jsx("strong", { className: css.amount, children: identity && availableCny !== null ? `¥${availableCny}` : t('member.unavailable') }), _jsx(IconChevronRightOutlineRegular, {})] }) }), _jsx("div", { className: css.nativeActions, "aria-label": t('member.nativeActions'), onClick: () => setOpen(false), children: renderNativeActions(open) }), ['video', 'characters', 'video-cards'].map(id => _jsxs("button", { type: "button", className: css.row, onClick: () => {
                            if (openBusinessPanel(id)) {
                                setOpen(false);
                                setError(false);
                            }
                        }, children: [_jsx(BusinessIcon, { id: id }), _jsx("span", { className: css.label, children: t(`member.business.${id}`) }), _jsx(IconChevronRightOutlineRegular, {})] }, id)), identity && _jsx("div", { className: css.logoutRow, children: _jsxs("button", { type: "button", className: css.row, disabled: !memberActions.logout || busy, "aria-busy": busy, onClick: () => void logout(), children: [_jsx("svg", { width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: _jsx("path", { d: "M10 4H4v16h6m4-13 5 5-5 5m-6-5h13" }) }), _jsx("span", { children: t('member.logout') })] }) }), error && _jsx("p", { role: "alert", children: t('member.failed') })] }), document.body)] });
}
function BusinessIcon({ id }) {
    if (id === 'characters')
        return _jsx(IconUserOutlineRegular, {});
    return _jsx("svg", { width: "16", height: "16", viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.5", "aria-hidden": "true", children: id === 'video' ? _jsxs(_Fragment, { children: [_jsx("circle", { cx: "6", cy: "18", r: "3" }), _jsx("circle", { cx: "18", cy: "18", r: "3" }), _jsx("path", { d: "m4 3 12 12M20 3 8 15" })] })
            : _jsxs(_Fragment, { children: [_jsx("rect", { x: "3", y: "6", width: "18", height: "15", rx: "2" }), _jsx("path", { d: "M6 3h12m-8 8 6 3-6 3Z" })] }) });
}
//# sourceMappingURL=MemberAccount.js.map