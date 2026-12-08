/** Localized controls shared by subtitle and cover settings. */
import { useEffect, useId, useRef, useState } from 'react'
import { Button, Input, Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import type { MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './VideoSettings.module.css'

/** Numeric input keeps incomplete typing local and commits only valid values. */
export function NumberField({ label, value, min, max, step = 1, unit, invalid, disabled = false, sliderStep, onChange }: {
  label: string
  value: number
  min: number
  max: number
  step?: number | 'any'
  unit: string
  invalid: string
  disabled?: boolean
  sliderStep?: number
  onChange: (value: number) => void
}) {
  const id = useId()
  const accepts = (number: number): boolean => Number.isFinite(number) && number >= min && number <= max
    && (step === 'any' || Math.abs((number - min) / step - Math.round((number - min) / step)) < 1e-8)
  const rounded = Number(value.toFixed(2))
  // Keep a finer numeric step exact if rounding would move off its native grid.
  const baseline = String(accepts(value) && (step === 'any' || accepts(rounded)) ? rounded : value)
  const [text, setText] = useState(baseline)
  const [edited, setEdited] = useState(false)
  const dirty = useRef(false)
  const cancel = (): void => { dirty.current = false; setEdited(false); setText(baseline) }
  useEffect(() => { dirty.current = false; setEdited(false); setText(baseline) }, [value, min, max, step, baseline])
  const number = edited ? text.trim() === '' ? NaN : Number(text) : value
  const valid = accepts(number)
  const commit = (): void => {
    if (!disabled && dirty.current && valid) {
      dirty.current = false
      if (number !== value) onChange(number)
      else cancel()
    }
  }
  return <div className={css.field}>
    <label htmlFor={id}>{label}</label>
    <span className={css.number}>
      <Input id={id} type="number"
        min={!edited && valid ? Math.min(min, Number(baseline)) : min}
        max={!edited && valid ? Math.max(max, Number(baseline)) : max} step={step} value={text} required
        data-uncommitted={edited && (text !== baseline || number !== value) ? 'true' : undefined}
        disabled={disabled} aria-invalid={!valid} aria-describedby={!valid ? `${id}-error` : undefined}
        onChange={(event) => {
          const next = event.currentTarget.value
          dirty.current = true; setEdited(true); setText(next)
        }} onBlur={commit}
        onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur() }} />
      <span>{unit}</span>
    </span>
    {sliderStep !== undefined && <input type="range" aria-label={label} min={min} max={max} step={sliderStep}
      value={valid ? number : value} disabled={disabled}
      onChange={(event) => { dirty.current = true; setEdited(true); setText(event.currentTarget.value) }}
      onPointerUp={commit} onBlur={commit} onPointerCancel={cancel}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancel() } }}
      onKeyUp={(event) => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) commit() }} />}
    {!valid && <span id={`${id}-error`} className={css.error}>{invalid}</span>}
  </div>
}

/** Contiguous choice groups use headings so the shared menu can scroll within the viewport. */
export function ChoiceField<Value extends string>({ label, value, options, disabled = false, listClassName, onOpen, onChange }: {
  label: string
  value: Value
  options: readonly { value: Value; label: string; disabled?: boolean; group?: string }[]
  disabled?: boolean
  listClassName?: string | undefined
  onOpen?: (() => void) | undefined
  onChange: (value: Value) => void
}) {
  const [open, setOpen] = useState(false)
  const selected = options.find(option => option.value === value)
  const items: MenuEntry[] = []
  let previousGroup: string | undefined
  for (const option of options) {
    if (option.group !== undefined && option.group !== previousGroup) {
      items.push({ type: 'label', id: `group:${items.length}`, text: option.group })
    }
    items.push({ id: option.value, label: option.label, disabled: option.disabled === true })
    previousGroup = option.group
  }
  return <div className={css.field}>
    <span>{label}</span>
    <Menu open={open && !disabled} portal autoFocus selectedId={value} listClassName={listClassName}
      anchor={<Button variant="outline" disabled={disabled} aria-label={label}
        aria-haspopup="menu" aria-expanded={open && !disabled} onClick={() => { if(!open)onOpen?.(); setOpen(!open) }}>
        {selected?.label ?? value}
      </Button>}
      onClose={() => { setOpen(false) }}
      onSelect={(id) => {
        const option = options.find(item => item.value === id)
        if (option !== undefined && option.disabled !== true) onChange(option.value)
        setOpen(false)
      }} items={items} />
  </div>
}

/** Color swatches affect renderer parameters, never a CSS imitation of the output. */
export function ColorField({ label, value, disabled = false, onChange }: {
  label: string
  value: string
  disabled?: boolean
  onChange: (value: string) => void
}) {
  const id = useId()
  const [color, setColor] = useState(value)
  useEffect(() => { setColor(value) }, [value])
  return <div className={css.field}>
    <label htmlFor={id}>{label}</label>
    <span className={css.color}>
      <input id={id} type="color" value={color} disabled={disabled}
        data-uncommitted={color !== value ? 'true' : undefined}
        onChange={(event) => { setColor(event.currentTarget.value) }}
        onBlur={() => { if (color !== value) onChange(color) }} />
      <span>{color}</span>
    </span>
  </div>
}

/** Native radio segments keep a field choice distinct from navigation tabs. */
export function SegmentedField<Value extends string>({ label, value, options, disabled, onChange }: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  disabled: boolean
  onChange: (value: Value) => void
}) {
  const id = useId()
  return <fieldset className={css.segments} disabled={disabled}>
    <legend>{label}</legend>
    <div>{options.map(option => <label key={option.value}>
      <input type="radio" name={id} value={option.value} checked={option.value === value}
        onChange={() => { if (!disabled) onChange(option.value) }} />
      <span>{option.label}</span>
    </label>)}</div>
  </fieldset>
}
