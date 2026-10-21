import { jsx as _jsx, Fragment as _Fragment, jsxs as _jsxs } from "react/jsx-runtime";
/** Root-scoped controller for the right Sidebar's Session content. */
import { useLayoutEffect, useRef } from 'react';
import { flushSync } from 'react-dom';
import { GlobalPanel } from "./GlobalPanel.js";
import css from './SidebarRight.module.css';
function SessionView({ view, visible, SessionProvider, renderSlot, mountView, width, viewportWidth, canShow }) {
    useLayoutEffect(() => mountView(view.reference), [mountView, view.reference]);
    const active = visible && view.selected;
    return _jsx("div", { className: css.session, hidden: !active, "data-sidebar-right-session": view.sessionId, children: _jsx(SessionProvider, { session: view.reference, children: renderSlot('rightbar.session', { width, viewportWidth, canShow, active, retainTab: view.retainTab }) }) });
}
/**
 * Keep independent Session subtrees and hide those outside the selected Conversation.
 * @param props - frame geometry, view targets and the authorized Session renderer.
 * @returns the foreground and retained background Sidebars.
 */
export function RightbarRoot({ usePanelInfo, useViews, useStore, bindPanelHost, ...props }) {
    const conversationVisible = usePanelInfo(info => info.activePanelId === null);
    const views = useViews(value => value);
    const panel = useStore(state => state.panel);
    const fullscreen = useStore(state => state.fullscreen);
    const panelRef = useRef(null);
    const returnFocus = useRef(null);
    useLayoutEffect(() => bindPanelHost({ automaticFullscreen: () => props.viewportWidth < 768 || !props.canShow,
        sessionAvailable: () => conversationVisible && views.some(view => view.selected), commit(change, focus) {
            const before = document.activeElement;
            const wasInside = panelRef.current?.contains(before) === true;
            if (focus && !wasInside && before instanceof HTMLElement)
                returnFocus.current = before;
            flushSync(change);
            if (focus) {
                if (!panelRef.current?.contains(document.activeElement))
                    panelRef.current?.focus({ preventScroll: true });
            }
            else if (wasInside && returnFocus.current?.isConnected)
                returnFocus.current.focus({ preventScroll: true });
        } }), [bindPanelHost, props.viewportWidth, props.canShow, conversationVisible, views]);
    return _jsxs(_Fragment, { children: [views.map(view => _jsx(SessionView, { ...props, view: view, visible: conversationVisible && panel === null }, view.sessionId)), panel && _jsx(GlobalPanel, { ...props, panel: panel, fullscreen: fullscreen, panelRef: panelRef })] });
}
//# sourceMappingURL=RightbarRoot.js.map