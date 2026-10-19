import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Localized controls shared by subtitle and cover settings. */
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Input, Menu } from '@deepseek-ai/dsh-client-ui-primitives';
import css from './VideoSettings.module.css';
/** Numeric input keeps incomplete typing local and commits only valid values. */
export function NumberField({ label, value, min, max, step = 1, unit, invalid, disabled = false, sliderStep, onChange }) {
    const id = useId();
    const accepts = (number) => Number.isFinite(number) && number >= min && number <= max
        && (step === 'any' || Math.abs((number - min) / step - Math.round((number - min) / step)) < 1e-8);
    const rounded = Number(value.toFixed(2));
    // Keep a finer numeric step exact if rounding would move off its native grid.
    const baseline = String(accepts(value) && (step === 'any' || accepts(rounded)) ? rounded : value);
    const [text, setText] = useState(baseline);
    const [edited, setEdited] = useState(false);
    const dirty = useRef(false);
    const cancel = () => { dirty.current = false; setEdited(false); setText(baseline); };
    useEffect(() => { dirty.current = false; setEdited(false); setText(baseline); }, [value, min, max, step, baseline]);
    const number = edited ? text.trim() === '' ? NaN : Number(text) : value;
    const valid = accepts(number);
    const commit = () => {
        if (!disabled && dirty.current && valid) {
            dirty.current = false;
            if (number !== value)
                onChange(number);
            else
                cancel();
        }
    };
    return _jsxs("div", { className: css.field, children: [_jsx("label", { htmlFor: id, children: label }), _jsxs("span", { className: css.number, children: [_jsx(Input, { id: id, type: "number", min: !edited && valid ? Math.min(min, Number(baseline)) : min, max: !edited && valid ? Math.max(max, Number(baseline)) : max, step: step, value: text, required: true, "data-uncommitted": edited && (text !== baseline || number !== value) ? 'true' : undefined, disabled: disabled, "aria-invalid": !valid, "aria-describedby": !valid ? `${id}-error` : undefined, onChange: event => {
                            const next = event.currentTarget.value;
                            dirty.current = true;
                            setEdited(true);
                            setText(next);
                        }, onBlur: commit, onKeyDown: event => { if (event.key === 'Enter')
                            event.currentTarget.blur(); } }), _jsx("span", { children: unit })] }), sliderStep !== undefined && _jsx("input", { type: "range", "aria-label": label, min: min, max: max, step: sliderStep, value: valid ? number : value, disabled: disabled, onChange: event => { dirty.current = true; setEdited(true); setText(event.currentTarget.value); }, onPointerUp: commit, onBlur: commit, onPointerCancel: cancel, onKeyDown: event => { if (event.key === 'Escape') {
                    event.preventDefault();
                    cancel();
                } }, onKeyUp: event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key))
                    commit(); } }), !valid && _jsx("span", { id: `${id}-error`, className: css.error, children: invalid })] });
}
/** Contiguous choice groups use headings so the shared menu can scroll within the viewport. */
export function ChoiceField({ label, value, options, disabled = false, listClassName, onOpen, onChange }) {
    const [open, setOpen] = useState(false);
    const selected = options.find(option => option.value === value);
    const items = [];
    let previousGroup;
    for (const option of options) {
        if (option.group !== undefined && option.group !== previousGroup) {
            items.push({ type: 'label', id: 'group:' + items.length, text: option.group });
        }
        items.push({ id: option.value, label: option.label, disabled: option.disabled === true });
        previousGroup = option.group;
    }
    return _jsxs("div", { className: css.field, children: [_jsx("span", { children: label }), _jsx(Menu, { open: open && !disabled, portal: true, autoFocus: true, selectedId: value, listClassName: listClassName, anchor: _jsx(Button, { variant: "outline", disabled: disabled, "aria-label": label, "aria-haspopup": "menu", "aria-expanded": open && !disabled, onClick: () => { if (!open)
                        onOpen?.(); setOpen(!open); }, children: selected?.label ?? value }), onClose: () => { setOpen(false); }, onSelect: id => {
                    const option = options.find(item => item.value === id);
                    if (option !== undefined && option.disabled !== true)
                        onChange(option.value);
                    setOpen(false);
                }, items: items })] });
}
/** Color swatches affect renderer parameters, never a CSS imitation of the output. */
export function ColorField({ label, value, disabled = false, onChange }) {
    const id = useId();
    const [color, setColor] = useState(value);
    useEffect(() => { setColor(value); }, [value]);
    return _jsxs("div", { className: css.field, children: [_jsx("label", { htmlFor: id, children: label }), _jsxs("span", { className: css.color, children: [_jsx("input", { id: id, type: "color", value: color, disabled: disabled, "data-uncommitted": color !== value ? 'true' : undefined, onChange: event => { setColor(event.currentTarget.value); }, onBlur: () => { if (color !== value)
                            onChange(color); } }), _jsx("span", { children: color })] })] });
}
/** Native radio segments keep a field choice distinct from navigation tabs. */
export function SegmentedField({ label, value, options, disabled, onChange }) {
    const id = useId();
    return _jsxs("fieldset", { className: css.segments, disabled: disabled, children: [_jsx("legend", { children: label }), _jsx("div", { children: options.map(option => _jsxs("label", { children: [_jsx("input", { type: "radio", name: id, value: option.value, checked: option.value === value, onChange: () => { if (!disabled)
                                onChange(option.value); } }), _jsx("span", { children: option.label })] }, option.value)) })] });
}
//# sourceMappingURL=Fields.js.map