import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Displays renderer-produced media without reconstructing text or crop in CSS. */
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import { PositionHandle } from "./PositionHandle.js";
import css from './VideoSettings.module.css';
/**
 * Show actual preview output and an optional previous output for comparison.
 * @param props - owner-validated media URLs and explicit user file selection.
 * @returns media preview controls.
 */
export function MediaPreview({ media, before, labels, guides, guideInset, handles, onTimeChange, onGuidesChange, onPickFile, accept, busy, hideThumbnail = false, hideOriginal = false }) {
    const id = useId();
    const root = useRef(null);
    const [wide, setWide] = useState(false);
    useEffect(() => {
        const node = root.current;
        if (node === null || typeof ResizeObserver === 'undefined')
            return;
        const observer = new ResizeObserver(entries => { setWide((entries[0]?.contentRect.width ?? 0) >= 520); });
        observer.observe(node);
        return () => { observer.disconnect(); };
    }, []);
    const [zoom, setZoom] = useState('fit');
    const [failedIds, setFailedIds] = useState(new Set());
    useEffect(() => { setFailedIds(new Set()); }, [media?.id, before?.id]);
    const [showBefore, setShowBefore] = useState(false);
    const displayed = showBefore && before !== undefined ? before : media;
    const paired = wide && before !== undefined && media !== undefined;
    const sides = paired ? [{ side: 'before', media: before }, { side: 'after', media }]
        : [{ side: showBefore && before !== undefined ? 'before' : 'after', media: displayed }];
    return _jsxs("section", { ref: root, className: css.card, "aria-labelledby": `${id}-heading`, "aria-busy": busy, children: [_jsxs("div", { className: css.toolbar, children: [_jsx("h3", { id: `${id}-heading`, children: labels.title }), !hideOriginal && _jsx(Button, { variant: "ghost", disabled: displayed === undefined, "aria-pressed": zoom === 'original', onClick: () => { setZoom(zoom === 'fit' ? 'original' : 'fit'); }, children: zoom === 'fit' ? labels.original : labels.fit })] }), before !== undefined && !paired && _jsx(Button, { variant: "outline", "aria-pressed": showBefore, onClick: () => { setShowBefore(!showBefore); }, children: showBefore ? labels.after : labels.before }), _jsx("div", { className: css.comparison, "data-paired": paired, children: sides.map(({ side, media: displayed }) => _jsxs("div", { className: css.comparisonSide, children: [before !== undefined && _jsx("h4", { children: side === 'before' ? labels.beforeLabel : labels.afterLabel }), displayed === undefined ? _jsx("p", { className: css.muted, children: labels.empty }) : _jsxs(_Fragment, { children: [_jsx("div", { className: `${css.previewScroll} ${css.previewViewport}`, "data-preview-size": zoom, children: _jsxs("div", { className: css.previewCanvas, style: {
                                            '--preview-natural-width': `${displayed.width}px`,
                                            '--preview-aspect-ratio': displayed.width / displayed.height,
                                        }, children: [displayed.kind === 'image'
                                                ? _jsx("img", { src: displayed.src, alt: displayed.caption, width: displayed.width, height: displayed.height, onError: () => { setFailedIds(current => new Set(current).add(side + ':' + displayed.id)); } }, displayed.id)
                                                : _jsx(PreviewVideo, { src: displayed.src, controls: true, preload: "metadata", "aria-label": displayed.caption, onPlay: event => {
                                                        root.current?.querySelectorAll('video').forEach(video => {
                                                            if (video !== event.currentTarget && !video.paused)
                                                                video.pause();
                                                        });
                                                    }, width: displayed.width, height: displayed.height, onTimeUpdate: event => { if (side === 'after')
                                                        onTimeChange?.(event.currentTarget.currentTime); }, onError: () => { setFailedIds(current => new Set(current).add(side + ':' + displayed.id)); } }, displayed.id), guides && side === 'after' && guideInset !== undefined && _jsx("div", { className: css.guide, "aria-hidden": "true", style: { top: `${guideInset.top}%`, right: `${guideInset.right}%`,
                                                    bottom: `${guideInset.bottom}%`, left: `${guideInset.left}%` } }), guides && side === 'after' && handles?.map(handle => _jsxs(Fragment, { children: [_jsx("div", { className: css.guide, "aria-hidden": "true", style: { left: `${(handle.position.x - handle.width / 2) * 100}%`,
                                                            top: `${(handle.position.y - handle.height / 2) * 100}%`, width: `${handle.width * 100}%`, height: `${handle.height * 100}%` } }), _jsx(PositionHandle, { position: handle.position, label: handle.label, onCommit: handle.onCommit, disabled: busy })] }, handle.key))] }) }), failedIds.has(side + ':' + displayed.id) && _jsx("p", { role: "alert", className: css.error, children: labels.failed }), _jsx("p", { className: css.muted, children: displayed.caption }), !hideThumbnail && displayed.kind === 'image' && (!paired || side === 'after') && _jsxs("figure", { className: css.previewScroll, children: [_jsx("img", { className: css.thumbnail, style: { width: displayed.width / 4 }, src: displayed.src, alt: labels.thumbnail }), _jsx("figcaption", { className: css.muted, children: labels.thumbnail })] })] })] }, side)) }), (guideInset !== undefined || (handles?.length ?? 0) > 0) && _jsx(Checkbox, { label: labels.guides, checked: guides, onChange: onGuidesChange }), onPickFile !== undefined && _jsxs("div", { className: css.field, children: [_jsx("label", { htmlFor: `${id}-file`, children: accept === 'image' ? labels.chooseImage : accept === 'video' ? labels.chooseVideo : labels.chooseMedia }), _jsx("input", { id: `${id}-file`, type: "file", accept: accept === 'image' ? 'image/*' : accept === 'video' ? 'video/*' : 'image/*,video/*', "aria-describedby": `${id}-material-hint`, disabled: busy, onChange: event => {
                            const file = event.currentTarget.files?.[0];
                            if (file !== undefined)
                                onPickFile(file);
                            event.currentTarget.value = '';
                        } }), _jsx("span", { id: `${id}-material-hint`, className: css.muted, children: labels.materialHint })] })] });
}
/** Unmounting a narrow-screen side also stops its real media playback. */
function PreviewVideo(props) {
    const ref = useRef(null);
    useEffect(() => {
        const video = ref.current;
        return () => { if (video !== null && !video.paused)
            video.pause(); };
    }, []);
    return _jsx("video", { ...props, ref: ref });
}
//# sourceMappingURL=MediaPreview.js.map