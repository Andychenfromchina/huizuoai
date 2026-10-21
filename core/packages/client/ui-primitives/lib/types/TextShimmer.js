import { jsx as _jsx } from "react/jsx-runtime";
/** Text-only activity animation with a stable span across lifecycle changes. */
import { memo, useMemo } from 'react';
import clsx from 'clsx';
import css from './TextShimmer.module.css';
/**
 * Render text with an optional moving highlight; inactive text keeps the same node.
 * @param props - localized text, running state, and owner styling.
 * @returns the retained text span.
 */
export const TextShimmer = memo(function TextShimmer({ children, active, className }) {
    const style = useMemo(() => ({
        '--dsh-text-shimmer-spread': `${children.length * 8}px`,
    }), [children.length]);
    return _jsx("span", { className: clsx(css.root, className), style: style, "data-text-shimmer": active || undefined, children: children });
});
//# sourceMappingURL=TextShimmer.js.map