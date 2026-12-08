/** Controlled ratio UI. Host capability is explicit; never fall back to the legacy single default. */
import { useId } from 'react'
import { previewFontWeight } from './font-labels.ts'
import type { FontInfo, SubtitleStyle } from '@deepseek-ai/dsh-video-settings/types'
import type { VideoSettingsProps } from './VideoSettings.tsx'
import css from './VideoSettings.module.css'

export const SUBTITLE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const
export type SubtitleRatio = typeof SUBTITLE_RATIOS[number]
export interface SubtitleRatioWorkspace {
  selected: SubtitleRatio
  drafts: Record<SubtitleRatio, { style: SubtitleStyle; dirty: boolean }>
  portraitSrc: string
  fonts: readonly FontInfo[]
  select: (ratio: SubtitleRatio) => void
  preview: () => void
  previewAvailable?: boolean
  /** Omit until the Host can save this exact ratio, revision and member scope. */
  saveDefault?: (ratio: SubtitleRatio) => Promise<void>
}

function ratioDimensions(ratio: SubtitleRatio): readonly [number, number] {
  const [width, height] = ratio.split(':')
  return [Number(width), Number(height)]
}

/** Browser-only approximation: same width-based units, not the Pillow/ffmpeg output. */
function DraftCanvas({ ratio, style, text, image, fonts, label }: {
  ratio: SubtitleRatio
  style: SubtitleStyle
  text: string
  image: string
  fonts: readonly FontInfo[]
  label?: string
}) {
  const clipId = useId()
  const font = fonts.find(face => face.fontId === style.fontId && face.available)
  const [rw, rh] = ratioDimensions(ratio)
  const width = style.referenceCanvas.width
  const height = width * rh / rw
  const lines = text.split('\n').flatMap((line) => {
    const chars = Array.from(line)
    const length = Math.max(1, style.maxCharsPerLine)
    return Array.from({ length: Math.max(1, Math.ceil(chars.length / length)) }, (_, i) => chars.slice(i * length, (i + 1) * length).join(''))
  })
  // Do not silently shrink/crop text into a fake successful result. Warn below on excess lines.
  const visibleLines = lines.slice(0, style.maxLines)
  const spacing = style.fontSizePx + style.lineSpacingPx
  return <svg viewBox={`0 0 ${width} ${height}`} className={css.ratioCanvas}
    role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    <defs><clipPath id={clipId}><rect width={width} height={height} /></clipPath></defs>
    <g clipPath={`url(#${clipId})`}>
      {/* Fill the 9:16 built-in illustration without stretching; formal render geometry is unchanged. */}
      <image href={image} x={0} width={width} height={height}
        preserveAspectRatio={ratio === '9:16' ? 'xMidYMid slice' : 'xMidYMid meet'} />
      {style.enabled && visibleLines.map((line, index) => <text key={index} x={style.x * width}
        y={style.y * height + (index - (visibleLines.length - 1) / 2) * spacing}
        textAnchor={style.align === 'left' ? 'start' : style.align === 'right' ? 'end' : 'middle'} dominantBaseline="central"
        fill={style.color} fontSize={style.fontSizePx} fontFamily={font?.family} fontWeight={previewFontWeight(font?.style)}
        fontStyle={/italic|oblique/i.test(font?.style ?? '') ? 'italic' : 'normal'}
        stroke={style.stroke.enabled ? style.stroke.color : 'none'} strokeWidth={style.stroke.enabled ? style.stroke.widthPx * 2 : 0}
        paintOrder="stroke" strokeLinejoin="round">{line}</text>)}
    </g>
  </svg>
}

export function SubtitleRatios({ workspace, text, disabled, onSelect, t }: {
  workspace: SubtitleRatioWorkspace
  text: string
  disabled: boolean
  onSelect: (ratio: SubtitleRatio) => void
  t: VideoSettingsProps['t']
}) {
  const current = workspace.drafts[workspace.selected]
  const lineCount = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(Array.from(line).length / Math.max(1, current.style.maxCharsPerLine))), 0)
  const [w, h] = ratioDimensions(workspace.selected)
  const height = current.style.referenceCanvas.width * h / w
  const longest = Math.min(current.style.maxCharsPerLine, Math.max(...text.split('\n').map(line => Array.from(line).length)))
  const textWidth = longest * current.style.fontSizePx + current.style.stroke.widthPx * 2
  const x = current.style.x * current.style.referenceCanvas.width
  const left = current.style.align === 'center' ? x - textWidth / 2 : current.style.align === 'right' ? x - textWidth : x
  const overflow = current.style.enabled && (lineCount > current.style.maxLines
    || left < current.style.safeLeft * current.style.referenceCanvas.width
    || left + textWidth > (1 - current.style.safeRight) * current.style.referenceCanvas.width
    || current.style.y * height + current.style.fontSizePx / 2 > height)
  return <div className={css.ratioPreview}>
    <div className={css.header}><h3>{t('subtitlePreviewTitle')}</h3><span className={css.muted}>{workspace.selected} · {t('ratioDraft')}</span></div>
    <div className={css.ratioStage}>
      <div style={{ width: `min(100%, ${360 * w / h}px)` }}>
        <DraftCanvas ratio={workspace.selected} style={current.style} text={text} image={workspace.portraitSrc}
          fonts={workspace.fonts} label={`${workspace.selected} ${t('ratioDraft')}`} />
      </div>
    </div>
    <div className={css.ratioStrip} role="group" aria-label={t('ratioSelect')}>
      {SUBTITLE_RATIOS.map(ratio => <button key={ratio} type="button" aria-pressed={ratio === workspace.selected}
        aria-label={`${ratio}${workspace.drafts[ratio].dirty ? ` · ${t('dirty')}` : ''}`}
        disabled={disabled} className={css.ratioButton} onClick={() => { onSelect(ratio) }}>
        <span className={css.ratioMini}><DraftCanvas ratio={ratio} style={workspace.drafts[ratio].style} text={text}
          image={workspace.portraitSrc} fonts={workspace.fonts} /></span>
        <span>{ratio}{workspace.drafts[ratio].dirty && <span aria-hidden="true" className={css.dirtyDot}> ●</span>}</span>
      </button>)}
    </div>
    {overflow && <p role="status" className={css.ratioWarning}>{t('ratioOverflow')}</p>}
  </div>
}
