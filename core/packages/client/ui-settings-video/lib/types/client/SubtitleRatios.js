import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Controlled ratio UI. Host capability is explicit; never fall back to the legacy single default. */
import { useId } from 'react';
import css from './VideoSettings.module.css';
export const SUBTITLE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
/** Browser-only approximation: same width-based units, not the Pillow/ffmpeg output. */
function DraftCanvas({ ratio, style, text, image, font, label }) {
    const clipId = useId();
    const [rw, rh] = ratio.split(':').map(Number);
    const width = style.referenceCanvas.width;
    const height = width * rh / rw;
    const lines = text.split('\n').flatMap(line => {
        const chars = Array.from(line);
        const length = Math.max(1, style.maxCharsPerLine);
        return Array.from({ length: Math.max(1, Math.ceil(chars.length / length)) }, (_, i) => chars.slice(i * length, (i + 1) * length).join(''));
    });
    // Do not silently shrink/crop text into a fake successful result. Warn below on excess lines.
    const visibleLines = lines.slice(0, style.maxLines);
    const spacing = style.fontSizePx + style.lineSpacingPx;
    return _jsxs("svg", { viewBox: `0 0 ${width} ${height}`, className: css.ratioCanvas, role: label ? 'img' : undefined, "aria-label": label, "aria-hidden": label ? undefined : true, children: [_jsx("defs", { children: _jsx("clipPath", { id: clipId, children: _jsx("rect", { width: width, height: height }) }) }), _jsxs("g", { clipPath: `url(#${clipId})`, children: [_jsx("image", { href: image, x: 0, width: width, height: height, preserveAspectRatio: ratio === '9:16' ? 'xMidYMid slice' : 'xMidYMid meet' }), style.enabled && visibleLines.map((line, index) => _jsx("text", { x: style.x * width, y: style.y * height + (index - (visibleLines.length - 1) / 2) * spacing, textAnchor: style.align === 'left' ? 'start' : style.align === 'right' ? 'end' : 'middle', dominantBaseline: "central", fill: style.color, fontSize: style.fontSizePx, fontFamily: font, stroke: style.stroke.enabled ? style.stroke.color : 'none', strokeWidth: style.stroke.enabled ? style.stroke.widthPx : 0, paintOrder: "stroke", strokeLinejoin: "round", children: line }, index))] })] });
}
export function SubtitleRatios({ workspace, text, disabled, onSelect, t }) {
    const current = workspace.drafts[workspace.selected];
    const lineCount = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(Array.from(line).length / Math.max(1, current.style.maxCharsPerLine))), 0);
    const [w, h] = workspace.selected.split(':').map(Number);
    const height = current.style.referenceCanvas.width * h / w;
    const longest = Math.min(current.style.maxCharsPerLine, Math.max(...text.split('\n').map(line => Array.from(line).length)));
    const textWidth = longest * current.style.fontSizePx + current.style.stroke.widthPx * 2;
    const x = current.style.x * current.style.referenceCanvas.width;
    const left = current.style.align === 'center' ? x - textWidth / 2 : current.style.align === 'right' ? x - textWidth : x;
    const overflow = current.style.enabled && (lineCount > current.style.maxLines
        || left < current.style.safeLeft * current.style.referenceCanvas.width
        || left + textWidth > (1 - current.style.safeRight) * current.style.referenceCanvas.width
        || current.style.y * height + current.style.fontSizePx / 2 > height);
    return _jsxs("div", { className: css.ratioPreview, children: [_jsxs("div", { className: css.header, children: [_jsx("h3", { children: t('preview') }), _jsxs("span", { className: css.muted, children: [workspace.selected, " \u00B7 ", t('ratioDraft')] })] }), _jsx("div", { className: css.ratioStage, children: _jsx("div", { style: { width: `min(100%, ${360 * w / h}px)` }, children: _jsx(DraftCanvas, { ratio: workspace.selected, style: current.style, text: text, image: workspace.portraitSrc, font: workspace.fontFamily, label: `${workspace.selected} ${t('ratioDraft')}` }) }) }), _jsx("div", { className: css.ratioStrip, role: "group", "aria-label": t('ratioSelect'), children: SUBTITLE_RATIOS.map(ratio => _jsxs("button", { type: "button", "aria-pressed": ratio === workspace.selected, "aria-label": `${ratio}${workspace.drafts[ratio].dirty ? ` · ${t('dirty')}` : ''}`, disabled: disabled, className: css.ratioButton, onClick: () => onSelect(ratio), children: [_jsx("span", { className: css.ratioMini, children: _jsx(DraftCanvas, { ratio: ratio, style: workspace.drafts[ratio].style, text: text, image: workspace.portraitSrc, font: workspace.fontFamily }) }), _jsxs("span", { children: [ratio, workspace.drafts[ratio].dirty && _jsx("span", { "aria-hidden": "true", className: css.dirtyDot, children: " \u25CF" })] })] }, ratio)) }), overflow && _jsx("p", { role: "status", className: css.ratioWarning, children: t('ratioOverflow') })] });
}
//# sourceMappingURL=SubtitleRatios.js.map