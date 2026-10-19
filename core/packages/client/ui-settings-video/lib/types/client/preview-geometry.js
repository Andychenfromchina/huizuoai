function object(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}
const number = (value) => typeof value === 'number' && Number.isFinite(value);
/** @param preview - actual measurements. @param seconds - clip time. @returns currently visible boxes. */
export function measuredBoxes(preview, seconds) {
    if (preview.target.kind !== 'subtitle' && preview.target.kind !== 'cover')
        return [];
    const previewTarget = preview.target;
    const targets = preview.measurements.targets;
    if (!Array.isArray(targets))
        return [];
    const match = targets.map(object).find(row => {
        const target = object(row?.target);
        return target?.kind === previewTarget.kind && (previewTarget.kind === 'subtitle'
            || target.platform === previewTarget.platform && target.orientation === previewTarget.orientation);
    });
    const canvas = object(match?.canvas);
    if (!canvas || !number(canvas.width) || !number(canvas.height) || canvas.width <= 0 || canvas.height <= 0 || !Array.isArray(match?.boxes))
        return [];
    const result = [];
    for (const entry of match.boxes) {
        const box = object(entry);
        if (!box || (box.role !== 'title' && box.role !== 'subtitle' && box.role !== 'caption'))
            continue;
        if (box.role === 'caption') {
            if (!Array.isArray(match.subtitle))
                continue;
            const cue = match.subtitle.map(object).find(item => item?.cue === box.cueIndex);
            if (!cue || !number(cue.start) || !number(cue.end) || seconds < cue.start || seconds >= cue.end)
                continue;
        }
        const bbox = box.bbox;
        if (!Array.isArray(bbox) || bbox.length !== 4)
            continue;
        const [left, top, right, bottom] = bbox;
        if (!number(left) || !number(top) || !number(right) || !number(bottom) || right <= left || bottom <= top)
            continue;
        result.push({ role: box.role, x: (left + right) / 2 / canvas.width, y: (top + bottom) / 2 / canvas.height,
            width: (right - left) / canvas.width, height: (bottom - top) / canvas.height });
    }
    return result;
}
/** @param draft - current style. @param box - measured bounds. @param next - requested center. @returns explicit position changes. */
export function positionPatch(draft, box, next) {
    if (!('referenceCanvas' in draft.style) && !('canvas' in draft.style))
        return {};
    const style = 'referenceCanvas' in draft.style ? draft.style : box.role === 'subtitle' ? draft.style.subtitle : draft.style.title;
    const x = Math.max(0, Math.min(1, next.x + (style.align === 'left' ? -box.width / 2 : style.align === 'right' ? box.width / 2 : 0)));
    if ('referenceCanvas' in draft.style)
        return { x, y: next.y };
    if (box.role === 'subtitle')
        return { subtitle: { x, y: next.y, positionMode: 'absolute' } };
    return { title: { x, y: next.y }, titleAnchor: 'visible-center' };
}
//# sourceMappingURL=preview-geometry.js.map