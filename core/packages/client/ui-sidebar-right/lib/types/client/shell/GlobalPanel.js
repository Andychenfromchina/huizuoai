import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Native right-column chrome for one root-scoped business panel. */
import { useLayoutEffect } from 'react';
import { FullscreenGlyph, ExitFullscreenGlyph } from "./SidebarRight.js";
import css from './SidebarRight.module.css';
/** Render native geometry without adopting, creating or selecting a Session. */
export function GlobalPanel({ panel, fullscreen: manualFullscreen, width, viewportWidth, canShow, panelRef, closePanel, togglePanelFullscreen, syncPresentation, renderSlot, t }) {
    const automatic = viewportWidth < 768 || !canShow;
    const fullscreen = automatic || manualFullscreen;
    useLayoutEffect(() => {
        syncPresentation({ shown: true, track: !automatic, fullscreen });
    }, [automatic, fullscreen, syncPresentation]);
    useLayoutEffect(() => () => { syncPresentation({ shown: false, track: false, fullscreen: false }); }, [syncPresentation]);
    return _jsxs("section", { ref: panelRef, className: `${css.panel} ${css.globalPanel}`, tabIndex: -1, style: { width: fullscreen ? '100vw' : width }, "aria-label": panel.title, "data-sidebar-right-global-panel": panel.key, "data-sidebar-right-panel": fullscreen ? 'fullscreen' : 'push', children: [_jsxs("header", { className: css.globalHeader, children: [_jsx("span", { className: css.globalTitle, children: panel.title }), _jsx("button", { type: "button", className: css.iconButton, disabled: automatic, "aria-label": t(fullscreen ? 'chrome.exitFullscreen' : 'chrome.toFullscreen'), onClick: () => { togglePanelFullscreen(panel); }, children: fullscreen ? _jsx(ExitFullscreenGlyph, {}) : _jsx(FullscreenGlyph, {}) }), _jsx("button", { type: "button", className: css.iconButton, "aria-label": t('dock.closeTab'), onClick: () => { closePanel(panel.key); }, children: _jsx("svg", { viewBox: "0 0 16 16", "aria-hidden": "true", children: _jsx("path", { d: "m4 4 8 8m0-8-8 8", fill: "none", stroke: "currentColor", strokeWidth: "1.5" }) }) })] }), _jsx("div", { className: css.globalBody, children: renderSlot('rightbar.panel', {}, { entryKey: panel.key }) })] });
}
//# sourceMappingURL=GlobalPanel.js.map