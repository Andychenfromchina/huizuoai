/** Subtitle and cover fields edit the same Host-owned style declarations. */
import { Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ReactNode } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import type { CoverStyle, CoverPatch, CoverText, CoverTextPatch, SubtitleStyle, SubtitlePatch, FontInfo, Stroke } from '@deepseek-ai/dsh-video-settings/types'
import { ChoiceField, ColorField, NumberField, SegmentedField } from './Fields.tsx'
import type { VideoSettingsKey } from './locales.ts'
import { fontMenuOptions } from './font-labels.ts'
import css from './VideoSettings.module.css'

type Copy = PropsLocale<'settings.video'>['t']
interface Common { fontStatus?: 'unknown'|'loading'|'ready'|'error'|undefined; onFontsOpen?: (()=>void)|undefined; t: Copy; disabled: boolean; fonts: readonly FontInfo[]; limits: Readonly<Record<string, number>> }

function NumberControl({ t, labelKey, value, onChange, min = 0, max = 4096, percent = false, disabled, limits }: {
  t: Copy
  labelKey: VideoSettingsKey
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  percent?: boolean
  disabled: boolean
  limits: Readonly<Record<string, number>>
}) {
  const maximum = labelKey === 'width' ? limits.maxWidth : labelKey === 'height' ? limits.maxHeight
    : (labelKey === 'fontSize' || labelKey === 'manualSize') ? limits.maxFontSizePx : labelKey === 'strokeWidth' ? limits.maxStrokeWidthPx
      : labelKey === 'maxLines' ? limits.maxCoverLines : labelKey === 'maxChars' ? limits.maxSubtitleChars
        : labelKey === 'spacing' ? limits.maxLineSpacingPx : undefined
  const minimum = labelKey === 'width' ? limits.minWidth : labelKey === 'height' ? limits.minHeight
    : (labelKey === 'fontSize' || labelKey === 'manualSize') ? limits.minFontSizePx : undefined
  return <NumberField label={t(labelKey)} value={percent ? value * 100 : value}
    min={minimum ?? min} max={percent ? max === 4096 ? 100 : max : maximum ?? max} step={['width', 'height', 'maxLines', 'maxChars'].includes(labelKey) ? 1 : 'any'}
    {...(['horizontal', 'vertical', 'focusX', 'focusY'].includes(labelKey) ? { sliderStep: 0.1 } : {})}
    unit={percent ? t('percent') : ''} invalid={t('invalidNumber')} disabled={disabled}
    onChange={(next) => { onChange(percent ? next / 100 : next) }} />
}

function FontControl({ t, fonts, value, disabled, onChange, fontStatus='ready', onFontsOpen }: Common & { value: { fontId: string }; onChange: (font: { fontId: string }) => void }) {
  const id = (font: { fontId: string }): string => font.fontId
  const selected = fonts.find(font => id(font) === id(value))
  const options = fontMenuOptions(fonts, id(value), t)
  if (selected === undefined) options.unshift({ value: id(value), label: `${value.fontId} — ${t(fontStatus==='ready'?'missingFont':fontStatus==='loading'?'resourcesLoading':fontStatus==='error'?'resourcesError':'resourcesNotLoaded')}`, disabled: true, group: '' })
  return <>
    <ChoiceField label={t('font')} value={id(value)} options={options} disabled={disabled} listClassName={css.fontMenu} onOpen={onFontsOpen}
      onChange={(key) => {
        const font = fonts.find(item => id(item) === key)
        if (font?.available) onChange({ fontId: font.fontId })
      }} />
    {fontStatus==='ready' && selected?.available !== true && <p className={css.error}>{t('missingFont')}</p>}
    {fontStatus==='error' && <p role="status" className={css.error}>{t('resourcesError')}</p>}
    {selected?.available === true && selected.glyphCheck !== 'SUPPORTED' && <p role="status" className={selected.glyphCheck === 'MISSING' ? css.error : undefined}>
      {t(selected.glyphCheck === 'MISSING' ? 'glyphMissing' : 'glyphUnverified')}
      {selected.glyphCheck === 'MISSING' && selected.missingGlyphs?.join(' ')}
    </p>}
  </>
}

function StrokeControls({ value, onChange, t, disabled, limits }: {
  value: Stroke
  onChange: (patch: Partial<Stroke>) => void
  t: Copy
  disabled: boolean
  limits: Readonly<Record<string, number>>
}) {
  return <>
    <Checkbox label={t('stroke')} checked={value.enabled} disabled={disabled} onChange={(enabled) => { onChange({ enabled }) }} />
    <div className={css.controlPair}>
      <ColorField label={t('strokeColor')} value={value.color} disabled={disabled || !value.enabled} onChange={(color) => { onChange({ color }) }} />
      <NumberControl limits={limits} t={t} labelKey="strokeWidth" value={value.widthPx} max={128} disabled={disabled || !value.enabled} onChange={(widthPx) => { onChange({ widthPx }) }} />
    </div>
  </>
}

function TextControls({ value, onChange, t, fonts, disabled, limits, fontStatus, onFontsOpen }: Common & { value: CoverText
  onChange: (patch: CoverTextPatch) => void }) {
  return <>
    <div className={css.controlPair}><div className={css.field}>
      <FontControl fontStatus={fontStatus} onFontsOpen={onFontsOpen} limits={limits} t={t} fonts={fonts}
        disabled={disabled} value={value} onChange={onChange} />
    </div>
    <ChoiceField label={t('sizing')} value={value.sizeMode} disabled={disabled} options={[
      { value: 'classic-fit' as const, label: t('widthFit') }, { value: 'manual' as const, label: t('manualSize') },
    ]} onChange={(sizeMode) => { onChange({ sizeMode }) }} />
    </div>
    {value.sizeMode === 'classic-fit' && <p className={css.muted}>{t('widthFitHint')}</p>}
    <div className={css.controlPair}>
      <NumberControl limits={limits} t={t} labelKey="manualSize" value={value.fontSizePx} min={1} disabled={disabled || value.sizeMode === 'classic-fit'} onChange={(fontSizePx) => { onChange({ fontSizePx }) }} />
      <ColorField label={t('color')} value={value.color} disabled={disabled} onChange={(color) => { onChange({ color }) }} />
    </div>
    <StrokeControls limits={limits} value={value.stroke} t={t} disabled={disabled} onChange={(stroke) => { onChange({ stroke }) }} />
  </>
}

function TextPositionControls({ value, onChange, t, disabled, limits }: Omit<Common, 'fonts'> & { value: CoverText; onChange: (patch: CoverTextPatch) => void }) {
  return <>
    <SegmentedField label={t('alignment')} value={value.align} disabled={disabled} options={(['left', 'center', 'right'] as const).map(item => ({ value: item, label: t(item) }))} onChange={(align) => { onChange({ align }) }} />
    <div className={css.controlPair}>
      <NumberControl limits={limits} t={t} labelKey="horizontal" value={value.x} percent disabled={disabled} onChange={(x) => { onChange({ x }) }} />
      <NumberControl limits={limits} t={t} labelKey="vertical" value={value.y} percent disabled={disabled} onChange={(y) => { onChange({ y }) }} />
    </div>
    <div className={css.controlPair}>
      <NumberControl limits={limits} t={t} labelKey="maxLines" value={value.maxLines} min={1} max={8} disabled={disabled} onChange={(maxLines) => { onChange({ maxLines }) }} />
      <NumberControl limits={limits} t={t} labelKey="spacing" value={value.lineSpacingPx} max={1024} disabled={disabled} onChange={(lineSpacingPx) => { onChange({ lineSpacingPx }) }} />
    </div>
  </>
}

/** Edit one subtitle draft; the owner commits each patch through videoSettings.call. */
export function SubtitleControls({ value, onChange, t, fonts, disabled, limits, fontStatus, onFontsOpen }: Common
  & { value: SubtitleStyle; onChange: (patch: SubtitlePatch) => void }) {
  return <div className={css.subtitleControls}>
    <details className={`${css.card} ${css.subtitleGroup}`} open><summary>{t('fontSettings')}</summary><div className={css.fields}>
      <Checkbox label={t('enabled')} checked={value.enabled} disabled={disabled} onChange={(enabled) => { onChange({ enabled }) }} />
      <div className={css.controlPair}>
        <div className={css.field}>
          <FontControl fontStatus={fontStatus} onFontsOpen={onFontsOpen} limits={limits} t={t} fonts={fonts}
            disabled={disabled} value={value} onChange={onChange} />
        </div>
        <NumberControl limits={limits} t={t} labelKey="fontSize" value={value.fontSizePx} min={1} disabled={disabled} onChange={(fontSizePx) => { onChange({ fontSizePx }) }} />
      </div>
      <ColorField label={t('color')} value={value.color} disabled={disabled} onChange={(color) => { onChange({ color }) }} />
      <StrokeControls limits={limits} value={value.stroke} t={t} disabled={disabled} onChange={(stroke) => { onChange({ stroke }) }} />
    </div></details>
    <details className={`${css.card} ${css.subtitleGroup}`} open><summary>{t('formatSettings')}</summary><div className={css.fields}>
      <div className={css.controlPair}>
        <SegmentedField label={t('lines')} value={String(value.maxLines)} disabled={disabled} options={[{ value: '1', label: t('single') }, { value: '2', label: t('double') }]}
          onChange={(next) => { onChange({ maxLines: next === '1' ? 1 : 2 }) }} />
        <SegmentedField label={t('alignment')} value={value.align} disabled={disabled} options={(['left', 'center', 'right'] as const).map(item => ({ value: item, label: t(item) }))} onChange={(align) => { onChange({
          align, x: align === 'left' ? value.safeLeft : align === 'right' ? 1 - value.safeRight : .5,
        }) }} />
      </div>
      <div className={css.controlPair}>
        <NumberControl limits={limits} t={t} labelKey="maxChars" value={value.maxCharsPerLine} min={1} max={120} disabled={disabled} onChange={(maxCharsPerLine) => { onChange({ maxCharsPerLine }) }} />
        <NumberControl limits={limits} t={t} labelKey="spacing" value={value.lineSpacingPx} max={1024} disabled={disabled} onChange={(lineSpacingPx) => { onChange({ lineSpacingPx }) }} />
      </div>
      <div className={css.controlPair}>
        <NumberControl limits={limits} t={t} labelKey="horizontal" value={value.x} percent disabled={disabled} onChange={(x) => { onChange({ x }) }} />
        <NumberControl limits={limits} t={t} labelKey="vertical" value={value.y} percent disabled={disabled} onChange={(y) => { onChange({ y }) }} />
      </div>
      <details className={css.advanced}><summary>{t('advanced')}</summary><div className={css.fields}>
        <NumberControl limits={limits} t={t} labelKey="left" value={value.safeLeft} max={49} percent disabled={disabled} onChange={(safeLeft) => { onChange({ safeLeft }) }} />
        <NumberControl limits={limits} t={t} labelKey="right" value={value.safeRight} max={49} percent disabled={disabled} onChange={(safeRight) => { onChange({ safeRight }) }} />
        <ChoiceField label={t('overflow')} value={value.overflow} disabled={disabled} options={[
          { value: 'warn' as const, label: t('warn') }, { value: 'wrap' as const, label: t('wrap') }, { value: 'fit-font' as const, label: t('shrink') },
        ]} onChange={(overflow) => { onChange({ overflow }) }} />
      </div></details>
    </div></details>
  </div>
}

/** Edit exactly one platform/orientation draft with explicit crop and overflow policy. */
export function CoverControls({ value, onChange, t, fonts, disabled, limits, fontStatus, onFontsOpen, titleContent,
  subtitleContent }: Common & {
    value: CoverStyle
    onChange: (patch: CoverPatch) => void
    titleContent?: ReactNode
    subtitleContent?: ReactNode
  }) {
  return <div className={css.coverControls}>
    <details className={css.coverGroup} open><summary>{t('mainTitle')}</summary><div className={css.coverText}>
      {titleContent}
      <TextControls fontStatus={fontStatus} onFontsOpen={onFontsOpen} limits={limits} value={value.title}
        t={t} fonts={fonts} disabled={disabled} onChange={(title) => { onChange({ title }) }} />
    </div></details>
    <details className={css.coverGroup} open><summary>{t('subTitle')}</summary><div className={css.coverText}>
      {subtitleContent}
      <Checkbox label={t('subTitleEnabled')} checked={value.subtitle.enabled} disabled={disabled} onChange={(enabled) => { onChange({ subtitle: { enabled } }) }} />
      <TextControls fontStatus={fontStatus} onFontsOpen={onFontsOpen} limits={limits} value={value.subtitle}
        t={t} fonts={fonts} disabled={disabled || !value.subtitle.enabled} onChange={(subtitle) => { onChange({ subtitle }) }} />
    </div></details>
    <details className={`${css.coverGroup} ${css.advanced}`}><summary>{t('advanced')}</summary><div className={css.coverText}>
      <h3>{t('mainTitle')}</h3>
      <ChoiceField label={t('titleAnchor')} value={value.titleAnchor} disabled={disabled} options={[
        { value: 'classic-reference' as const, label: t('classicAnchor') }, { value: 'visible-center' as const, label: t('visibleCenter') },
      ]} onChange={(titleAnchor) => { onChange({ titleAnchor }) }} />
      <TextPositionControls limits={limits} value={value.title} t={t} disabled={disabled} onChange={(title) => { onChange({ title }) }} />
      <h3>{t('subTitle')}</h3>
      <TextPositionControls limits={limits} value={value.subtitle} t={t} disabled={disabled || !value.subtitle.enabled} onChange={(subtitle) => { onChange({ subtitle: subtitle.x !== undefined || subtitle.y !== undefined ? { ...subtitle, positionMode: 'absolute' } : subtitle }) }} />
      <ChoiceField label={t('positionMode')} value={value.subtitle.positionMode} disabled={disabled} options={[
        { value: 'after-title' as const, label: t('afterTitle') }, { value: 'absolute' as const, label: t('absolute') },
      ]} onChange={(positionMode) => { onChange({ subtitle: { positionMode } }) }} />
      <NumberField label={t('titleGap')} value={value.subtitle.gapEm} min={0} max={limits.maxGapEm ?? 10} step="any" unit={t('em')} invalid={t('invalidNumber')} disabled={disabled} onChange={(gapEm) => { onChange({ subtitle: { gapEm } }) }} />
      <p className={css.muted}>{t('titleGapHint')}</p>
      <NumberControl limits={limits} t={t} labelKey="textWidth" value={value.textMaxWidth} min={1} percent disabled={disabled} onChange={(textMaxWidth) => { onChange({ textMaxWidth }) }} />
      <NumberControl limits={limits} t={t} labelKey="safeInset" value={value.safeInset} max={49} percent disabled={disabled} onChange={(safeInset) => { onChange({ safeInset }) }} />
      <ChoiceField label={t('overflow')} value={value.overflow} disabled={disabled} options={[
        { value: 'warn' as const, label: t('warn') }, { value: 'wrap' as const, label: t('wrap') }, { value: 'fit-font' as const, label: t('shrink') },
      ]} onChange={(overflow) => { onChange({ overflow }) }} />
    </div></details>
    <details className={css.coverGroup}><summary>{t('background')}</summary><div className={css.coverText}>
      <ChoiceField label={t('crop')} value={value.background.cropPolicy} disabled={disabled} options={[
        { value: 'classic' as const, label: t('cropClassic') }, { value: 'full-source' as const, label: t('cropFull') },
      ]} onChange={(cropPolicy) => { onChange({ background: { cropPolicy } }) }} />
      <ChoiceField label={t('background')} value={value.background.fit} disabled={disabled} options={[
        { value: 'cover' as const, label: t('cover') }, { value: 'contain' as const, label: t('contain') },
      ]} onChange={(fit) => { onChange({ background: { fit } }) }} />
      <NumberField label={t('zoom')} value={value.background.zoom} min={limits.minZoom ?? 0.01} max={limits.maxZoom ?? 8} step="any" unit="" invalid={t('invalidNumber')} disabled={disabled} onChange={(zoom) => { onChange({ background: { zoom } }) }} />
      <NumberControl limits={limits} t={t} labelKey="focusX" value={value.background.focusX} percent disabled={disabled} onChange={(focusX) => { onChange({ background: { focusX } }) }} />
      <NumberControl limits={limits} t={t} labelKey="focusY" value={value.background.focusY} percent disabled={disabled} onChange={(focusY) => { onChange({ background: { focusY } }) }} />
      <Checkbox label={t('autoBrightness')} checked={value.background.autoBrightness} disabled={disabled} onChange={(autoBrightness) => { onChange({ background: { autoBrightness } }) }} />
      <NumberField label={t('brightness')} value={value.background.brightness} min={0} max={limits.maxBrightness ?? 4} step="any" unit="" invalid={t('invalidNumber')} disabled={disabled} onChange={(brightness) => { onChange({ background: { brightness } }) }} />
      <Checkbox label={t('gradientEnabled')} checked={value.background.gradient.enabled} disabled={disabled} onChange={(enabled) => { onChange({ background: { gradient: { enabled } } }) }} />
      <NumberControl limits={limits} t={t} labelKey="gradientStart" value={value.background.gradient.start} percent disabled={disabled} onChange={(start) => { onChange({ background: { gradient: { start } } }) }} />
      <NumberControl limits={limits} t={t} labelKey="gradient" value={value.background.gradient.strength} max={255} disabled={disabled} onChange={(strength) => { onChange({ background: { gradient: { strength } } }) }} />
    </div></details>
    <details className={css.coverGroup}><summary>{t('canvas')} · {value.canvas.width} × {value.canvas.height}</summary><div className={css.coverText}>
      <p className={css.muted}>{t('aspectRatio')}: {(value.canvas.width / value.canvas.height).toFixed(3)}:1</p>
      <div className={css.controlPair}>
        <NumberControl limits={limits} t={t} labelKey="width" value={value.canvas.width} min={1} disabled={disabled} onChange={(width) => { onChange({ canvas: { width } }) }} />
        <NumberControl limits={limits} t={t} labelKey="height" value={value.canvas.height} min={1} disabled={disabled} onChange={(height) => { onChange({ canvas: { height } }) }} />
      </div>
    </div></details>
  </div>
}
