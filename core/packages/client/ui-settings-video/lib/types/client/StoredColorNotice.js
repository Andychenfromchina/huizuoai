import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Option A (chat E): a saved auto/custom default shows the release message and one 「改为原色」 button.
    Only that click saves { color: { mode: 'original' } }; nothing is rewritten before it. */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './VideoSettings.module.css';
export function StoredColorNotice({ mode, disabled, t, onOriginal }) {
    return _jsxs("div", { className: css.field, "data-color-mode": mode, children: [_jsx("span", { children: t('colorMode') }), _jsx("p", { className: css.muted, "data-testid": "color-original-only", children: t('colorOriginalOnlyHint') }), _jsx(Button, { variant: "outline", disabled: disabled, onClick: onOriginal, children: t('switchToOriginalColor') })] });
}
//# sourceMappingURL=StoredColorNotice.js.map