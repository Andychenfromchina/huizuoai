import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Immediate, browser-only cover style samples; never a rendered work or Host receipt. */
import { useEffect, useId, useMemo, useState } from 'react';
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './VideoSettings.module.css';
// Same source policy as the existing configured cover template, without changing the image ratio.
function backgroundGeometry(style, source) {
    const { width, height } = style.canvas;
    const bg = style.background;
    const usableHeight = bg.cropPolicy === 'classic' ? Math.floor(source.height * .73) : source.height;
    const fill = Math.max(width / source.width, height / usableHeight);
    const backing = { x: (width - source.width * fill) * bg.focusX, y: (height - usableHeight * fill) * bg.focusY, scale: fill };
    const scale = (bg.fit === 'cover' ? fill : Math.min(width / source.width, height / usableHeight)) * bg.zoom;
    const foreground = { x: (width - source.width * scale) * bg.focusX, y: (height - usableHeight * scale) * bg.focusY, scale };
    const classic = bg.cropPolicy === 'classic' && bg.fit === 'cover' && bg.zoom === 1 && bg.focusX === .5 && bg.focusY === .5;
    if (classic)
        foreground.y = (height - usableHeight * scale) * .6;
    return { usableHeight, backing, foreground, classic };
}
/** Native font metrics keep all existing text controls live; Pillow remains the formal renderer. */
function textLayout(context, text, spec, role, style, fonts, title) {
    const font = fonts.find(font => font.fontId === spec.fontId && font.available);
    const family = font?.family ?? 'sans-serif';
    const weight = /bold|heavy|black|w[6-9]/i.test(font?.style ?? '') ? '700' : '400';
    const italic = /italic|oblique/i.test(font?.style ?? '') ? 'italic' : 'normal';
    const { width, height } = style.canvas;
    const maxWidth = width * Math.min(style.textMaxWidth, 1 - style.safeInset * 2);
    const radius = spec.stroke.enabled ? Math.round(spec.stroke.widthPx) : 0;
    const measure = (value, size) => {
        if (!context)
            return { advance: Array.from(value).length * size, left: 0, right: Array.from(value).length * size, top: 0, bottom: size };
        context.font = `${italic} ${weight} ${size}px ${JSON.stringify(family)}`;
        context.textBaseline = 'top';
        const metrics = context.measureText(value);
        return { advance: metrics.width, left: -metrics.actualBoundingBoxLeft, right: metrics.actualBoundingBoxRight,
            top: -metrics.actualBoundingBoxAscent, bottom: metrics.actualBoundingBoxDescent };
    };
    let size = Math.max(1, Math.round(spec.fontSizePx));
    if (spec.sizeMode === 'classic-fit') {
        const longest = text.split('\n').sort((a, b) => measure(b, 32).advance - measure(a, 32).advance)[0] ?? '';
        size = role === 'title' ? Math.max(Math.floor(Math.min(maxWidth / Math.max(Array.from(longest.replace(/ /g, '')).length, 1), width * .28)), 48) : Math.floor(width * .076);
        const advance = measure(longest, size).advance;
        if (advance > 0 && Math.abs(advance - maxWidth) > 2)
            size = Math.max(role === 'title' ? 24 : 18, Math.floor(size * maxWidth / advance));
    }
    for (;;) {
        const lines = text.split('\n').flatMap(paragraph => {
            if (style.overflow !== 'wrap')
                return [paragraph];
            const wrapped = [];
            let line = '';
            for (const char of Array.from(paragraph)) {
                const trial = measure(line + char, size);
                if (line && !/\p{Mark}/u.test(char) && trial.right - trial.left + radius * 2 > maxWidth) {
                    wrapped.push(line);
                    line = char;
                }
                else
                    line += char;
            }
            return [...wrapped, line];
        });
        const metrics = lines.map(line => measure(line, size));
        const step = size + spec.lineSpacingPx;
        const visible = style.titleAnchor === 'visible-center' || role === 'subtitle' && style.subtitle.positionMode === 'absolute';
        const afterTitle = role === 'subtitle' && style.subtitle.positionMode === 'after-title' && title !== undefined;
        const top = Math.min(...metrics.map((m, index) => m.top + index * step - radius));
        const bottom = Math.max(...metrics.map((m, index) => m.bottom + index * step + radius));
        const y = afterTitle ? title.lastY + Math.floor(title.size * style.subtitle.gapEm)
            : visible ? height * spec.y - (top + bottom) / 2 : Math.floor(height * spec.y) - Math.floor(size * .5);
        const factor = spec.align === 'left' ? 0 : spec.align === 'right' ? 1 : .5;
        const positioned = lines.map((text, index) => {
            const m = metrics[index];
            return { text, x: Math.round(visible ? width * spec.x - m.left - (m.right - m.left) * factor : width * spec.x - m.advance * factor), y: Math.round(y + index * step) };
        });
        const overflow = lines.length > spec.maxLines || positioned.some((line, index) => {
            if (!line.text)
                return false;
            const m = metrics[index];
            return line.x + m.left - radius < width * style.safeInset || line.x + m.right + radius > width * (1 - style.safeInset)
                || line.y + m.top - radius < height * style.safeInset || line.y + m.bottom + radius > height * (1 - style.safeInset)
                || m.right - m.left + radius * 2 > maxWidth;
        });
        if (style.overflow !== 'fit-font' || !overflow || size <= 1 || lines.length > spec.maxLines)
            return { size, family, weight, italic, lastY: positioned.at(-1)?.y ?? y, overflow, missingFont: !font, lines: positioned };
        size = Math.max(1, Math.min(size - 1, Math.floor(size * .9)));
    }
}
function DraftCover({ style, content, fonts, fontStatus, portraitSrc, source, loaded, guides, label, context, t }) {
    const id = useId();
    const { width, height } = style.canvas;
    const geometry = backgroundGeometry(style, source);
    const title = textLayout(context, content.title ?? '', style.title, 'title', style, fonts);
    const subtitle = style.subtitle.enabled && content.subtitle ? textLayout(context, content.subtitle, style.subtitle, 'subtitle', style, fonts, title) : undefined;
    // Small native-canvas sampling only estimates the classic brightness threshold; it is never an exported image.
    const brightness = useMemo(() => {
        if (!loaded || !style.background.autoBrightness)
            return 1;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx)
            return 1;
        for (const placement of geometry.classic ? [geometry.foreground] : [geometry.backing, geometry.foreground]) {
            ctx.drawImage(loaded, 0, 0, source.width, geometry.usableHeight, placement.x * 32 / width, placement.y * 32 / height, source.width * placement.scale * 32 / width, geometry.usableHeight * placement.scale * 32 / height);
        }
        const pixels = ctx.getImageData(0, 0, 32, 32).data;
        let luminance = 0;
        for (let i = 0; i < pixels.length; i += 4)
            luminance += .299 * pixels[i] + .587 * pixels[i + 1] + .114 * pixels[i + 2];
        luminance /= 32 * 32;
        return luminance < 125 ? Math.min(1.7, 128 / Math.max(luminance, 1)) : 1;
    }, [loaded, style.background, source, width, height]);
    const image = (placement) => _jsx("g", { transform: `translate(${placement.x} ${placement.y}) scale(${placement.scale})`, children: _jsx("image", { href: portraitSrc, width: source.width, height: source.height, preserveAspectRatio: "xMidYMid meet", clipPath: `url(#${id}-source)` }) });
    const text = (layout, spec, role) => _jsx("g", { "data-role": role, fontFamily: layout.family, fontSize: layout.size, fontWeight: layout.weight, fontStyle: layout.italic, fill: spec.color, stroke: spec.stroke.enabled ? spec.stroke.color : 'none', strokeWidth: spec.stroke.enabled ? Math.round(spec.stroke.widthPx) * 2 : 0, paintOrder: "stroke", strokeLinejoin: "round", children: layout.lines.map((line, index) => _jsx("text", { x: line.x, y: line.y, dominantBaseline: "text-before-edge", 
            // Match Canvas metrics; the shell's inherited CJK autospace is absent from measureText.
            style: { fontFamily: JSON.stringify(layout.family), fontSize: layout.size, fontWeight: layout.weight, fontStyle: layout.italic,
                fontKerning: 'auto', letterSpacing: 0, wordSpacing: 0, textAnchor: 'start', textAutospace: 'no-autospace' }, children: line.text }, index)) });
    return _jsxs(_Fragment, { children: [_jsxs("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": label, style: { display: 'block', width: '100%', height: 'auto', background: '#d0d3d8' }, children: [_jsxs("defs", { children: [_jsx("clipPath", { id: `${id}-canvas`, children: _jsx("rect", { width: width, height: height }) }), _jsx("clipPath", { id: `${id}-source`, children: _jsx("rect", { width: source.width, height: geometry.usableHeight }) }), _jsx("filter", { id: `${id}-blur`, x: "-50%", y: "-50%", width: "200%", height: "200%", children: _jsx("feGaussianBlur", { stdDeviation: "30" }) }), _jsxs("linearGradient", { id: `${id}-gradient`, x1: "0", x2: "0", y1: "0", y2: "1", children: [_jsx("stop", { offset: style.background.gradient.start, stopColor: "black", stopOpacity: "0" }), _jsx("stop", { offset: "1", stopColor: "black", stopOpacity: style.background.gradient.strength / 255 })] })] }), _jsxs("g", { clipPath: `url(#${id}-canvas)`, children: [_jsxs("g", { style: { filter: `${brightness !== 1 ? `brightness(${brightness}) contrast(1.08) saturate(1.06) ` : ''}brightness(${style.background.brightness})` }, children: [!geometry.classic && _jsx("g", { filter: `url(#${id}-blur)`, children: image(geometry.backing) }), image(geometry.foreground)] }), style.background.gradient.enabled && style.background.gradient.start < 1 && _jsx("rect", { width: width, height: height, fill: `url(#${id}-gradient)` }), fontStatus === 'ready' && !title.missingFont && text(title, style.title, 'title'), fontStatus === 'ready' && subtitle && !subtitle.missingFont && text(subtitle, style.subtitle, 'subtitle'), guides && _jsx("rect", { x: width * style.safeInset, y: height * style.safeInset, width: width * (1 - style.safeInset * 2), height: height * (1 - style.safeInset * 2), fill: "none", stroke: "#5682f2", strokeWidth: "1", strokeDasharray: "5 4", vectorEffect: "non-scaling-stroke" })] })] }), fontStatus !== 'ready' ? _jsx("p", { role: "status", className: css.muted, children: t(fontStatus === 'loading' ? 'resourcesLoading' : fontStatus === 'error' ? 'resourcesError' : 'resourcesNotLoaded') })
                : title.missingFont || subtitle?.missingFont ? _jsx("p", { role: "status", className: css.muted, children: t('missingFont') })
                    : (title.overflow || subtitle?.overflow) && _jsx("p", { role: "status", className: css.muted, children: t('ratioOverflow') })] });
}
export function CoverDraftPreview({ current, adjacent, content, fonts, fontStatus, loadFonts, portraitSrc, t, currentOrientation, guides, onGuidesChange, busy }) {
    const [zoom, setZoom] = useState(false);
    const [image, setImage] = useState();
    const [loadedSource, setLoadedSource] = useState();
    const [failedSource, setFailedSource] = useState();
    const context = useMemo(() => document.createElement('canvas').getContext('2d'), []);
    useEffect(() => { if (fontStatus === 'unknown' && !busy)
        void loadFonts(); }, [fontStatus, busy, loadFonts]);
    useEffect(() => {
        let current = true;
        setImage(undefined);
        setLoadedSource(undefined);
        setFailedSource(undefined);
        const image = new Image();
        image.onload = () => { if (current) {
            setImage(image);
            setLoadedSource(portraitSrc);
        } };
        image.onerror = () => { if (current)
            setFailedSource(portraitSrc); };
        image.src = portraitSrc;
        return () => { current = false; };
    }, [portraitSrc]);
    const ready = loadedSource === portraitSrc && image !== undefined && image.naturalWidth > 0 && image.naturalHeight > 0;
    // The bundled portrait is 3:4, so its first paint does not wait for an asynchronous Host call.
    const source = useMemo(() => ready ? { width: image.naturalWidth, height: image.naturalHeight } : { width: 1497, height: 1996 }, [ready, image]);
    const failed = failedSource === portraitSrc;
    const shared = { content, fonts, fontStatus, portraitSrc, source, loaded: ready ? image : undefined, guides, context, t };
    return _jsxs("section", { className: css.card, "aria-label": t('styleExample'), children: [_jsxs("div", { className: css.toolbar, children: [_jsx("h3", { children: t('styleExample') }), _jsx(Button, { variant: "ghost", disabled: !ready || failed, "aria-pressed": zoom, onClick: () => { setZoom(!zoom); }, children: t(zoom ? 'fit' : 'original') })] }), failed ? _jsx("p", { role: "alert", className: css.error, children: t('mediaFailed') }) : _jsxs(_Fragment, { children: [_jsx("div", { className: `${css.previewScroll} ${css.previewViewport}`, "data-preview-size": zoom ? 'original' : 'fit', children: _jsx("div", { className: css.previewCanvas, style: { '--preview-natural-width': `${current.canvas.width}px`, '--preview-aspect-ratio': current.canvas.width / current.canvas.height }, children: _jsx(DraftCover, { ...shared, style: current, label: `${t(currentOrientation === 'vertical' ? 'portrait' : 'landscape')} · ${t('styleExample')}` }) }) }), _jsxs("div", { className: css.coverAdjacent, children: [_jsx("h3", { children: t(currentOrientation === 'vertical' ? 'landscape' : 'portrait') }), adjacent ? _jsx("div", { style: { width: `min(100%, ${110 * adjacent.canvas.width / adjacent.canvas.height}px)`, justifySelf: 'center' }, children: _jsx(DraftCover, { ...shared, style: adjacent, label: `${t(currentOrientation === 'vertical' ? 'landscape' : 'portrait')} · ${t('styleExample')}` }) }) : _jsx("p", { role: "status", className: css.muted, children: t('readError') })] })] }), _jsx(Checkbox, { label: t('guides'), checked: guides, disabled: busy, onChange: onGuidesChange })] });
}
//# sourceMappingURL=CoverDraftPreview.js.map