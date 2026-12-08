/** Editing controls consume the shared Host style; no separate settings store. */
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Style, StylePatch } from '@deepseek-ai/dsh-video-settings/types'
import { ChoiceField, NumberField } from './Fields.tsx'
import { StoredColorNotice } from './StoredColorNotice.tsx'
import type { zh } from './locales.ts'
import css from './VideoSettings.module.css'

/** The shared Style union owns the editing wire shape. */
type Editing = Extract<Style, { pace: string }>

/** Global preferences contain reusable editing defaults, never per-work music. */
export function EditingControls({ value, disabled, t, onChange }: {
  value: Editing
  disabled: boolean
  t: (key: keyof typeof zh) => string
  onChange: (patch: StylePatch | ((style: Style) => StylePatch)) => void
}) {
  const change = (update: (current: Editing) => StylePatch): void => {
    onChange(style => 'pace' in style ? update(style) : {})
  }
  const { targetDuration, color } = value
  const number = (label: keyof typeof zh, current: number, min: number, max: number, change: (next: number) => void, blocked = false) =>
    <NumberField label={t(label)} value={current} min={min} max={max} step="any" unit="" {...(label === 'originalVolume' ? { sliderStep: 0.01 } : {})}
      invalid={t('invalidNumber')} disabled={disabled || blocked} onChange={change} />
  return <div className={css.editingControls}>
    <section className={css.editingSection} aria-label={t('editingRhythm')}>
      <h3>{t('editingRhythm')}</h3>
      <ChoiceField label={t('filmAspectRatio')} value={value.outputAspectRatio ?? 'source'} disabled={disabled}
        options={[{ value: 'source', label: t('followSource') }, { value: '4:3', label: '4:3' }, { value: '9:16', label: '9:16' }] as const}
        onChange={(ratio) => { onChange({ outputAspectRatio: ratio === 'source' ? null : ratio }) }} />
      <ChoiceField label={t('editingPace')} value={value.pace} disabled={disabled}
        options={(['soothing', 'natural', 'tight'] as const).map(v => ({ value: v, label: t(v) }))}
        onChange={(pace) => { onChange({ pace }) }} />
      <ChoiceField label={t('targetDuration')} value={targetDuration.mode} disabled={disabled}
        options={[{ value: 'smart', label: t('smart') }, { value: 'range', label: t('range') }]}
        onChange={(mode) => { onChange({ targetDuration: mode === 'smart' ? { mode } : { mode, minSeconds: 1, maxSeconds: 600 } }) }} />
      {targetDuration.mode === 'range' && <div className={css.controlPair}>
        {number('minSeconds', targetDuration.minSeconds, 0.001, targetDuration.maxSeconds,
          (minSeconds) => {
            change(current => current.targetDuration.mode === 'range' ? { targetDuration: { ...current.targetDuration, minSeconds } } : {})
          })}
        {number('maxSeconds', targetDuration.maxSeconds, targetDuration.minSeconds, 600,
          (maxSeconds) => {
            change(current => current.targetDuration.mode === 'range' ? { targetDuration: { ...current.targetDuration, maxSeconds } } : {})
          })}
      </div>}
      {targetDuration.mode === 'range' && <p className={css.muted}>{t('durationHint')}</p>}
      <ChoiceField label={t('pauseHandling')} value={value.pause} disabled={disabled}
        options={(['preserve', 'moderate', 'tight'] as const).map(v => ({ value: v, label: t(v) }))}
        onChange={(pause) => { onChange({ pause }) }} />
      <p className={css.muted}>{t(value.pause === 'preserve' ? 'pacePreserved' : 'wordTimingRequired')}</p>
      {/* This release: original colours only (owner, 14 Oct 13:03). The engine refuses auto/custom before any
        work (EDIT_COLOR_ORIGINAL_ONLY). A stored auto/custom default is never rewritten silently: only the
        user's own choice of 原色 saves { color: { mode: 'original' } }. How a stored auto/custom default looks
        is StoredColorNotice (option A or B; the owner chooses). */}
      {color.mode === 'original' ? <>
        <ChoiceField label={t('colorMode')} value={color.mode} disabled={disabled}
          options={[{ value: 'original' as const, label: t('originalColor') }]}
          onChange={(mode) => { onChange({ color: { mode } }) }} />
        <p className={css.muted} data-testid="color-original-only">{t('colorOriginalOnlyHint')}</p>
      </> : <StoredColorNotice mode={color.mode} disabled={disabled} t={t}
        onOriginal={() => { onChange({ color: { mode: 'original' } }) }} />}
    </section>
    <section className={css.editingSection} aria-label={t('editingSound')}>
      <h3>{t('editingSound')}</h3>
      <Checkbox label={t('originalAudio')} checked={value.audio.originalEnabled} disabled={disabled}
        onChange={(originalEnabled) => { onChange({ audio: { originalEnabled } }) }} />
      {number('originalVolume', value.audio.originalVolume, 0, 2,
        (originalVolume) => { onChange({ audio: { originalVolume } }) }, !value.audio.originalEnabled)}
    </section>
  </div>
}
