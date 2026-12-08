/** Immediate, browser-only cover style samples; never a rendered work or Host receipt. */
import { useEffect, useId, useMemo, useReducer, useState } from 'react'
import type { CSSProperties } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import type { Content, CoverStyle, CoverText, FontInfo, Orientation } from '@deepseek-ai/dsh-video-settings/types'
import type { VideoSettingsProps } from './VideoSettings.tsx'
import { previewFontWeight } from './font-labels.ts'
import css from './VideoSettings.module.css'

type ImageSize = { width: number; height: number }
type Placement = { x: number; y: number; scale: number }
type FontStatus = 'unknown' | 'loading' | 'ready' | 'error'
type TextLayout = {
  size: number
  family: string
  weight: string
  italic: string
  lastY: number
  inkBottom: number
  overflow: boolean
  missingFont: boolean
  lines: { text: string; x: number; y: number }[]
}

// Same source policy as the existing configured cover template, without changing the image ratio.
function backgroundGeometry(style: CoverStyle, source: ImageSize) {
  const { width, height } = style.canvas
  const bg = style.background
  const usableHeight = bg.cropPolicy === 'classic' ? Math.floor(source.height * .73) : source.height
  const fill = Math.max(width / source.width, height / usableHeight)
  const backing: Placement = { x: (width - source.width * fill) * bg.focusX, y: (height - usableHeight * fill) * bg.focusY, scale: fill }
  const scale = (bg.fit === 'cover' ? fill : Math.min(width / source.width, height / usableHeight)) * bg.zoom
  const foreground: Placement = { x: (width - source.width * scale) * bg.focusX, y: (height - usableHeight * scale) * bg.focusY, scale }
  const classic = bg.cropPolicy === 'classic' && bg.fit === 'cover' && bg.zoom === 1 && bg.focusX === .5 && bg.focusY === .5
  if (classic) foreground.y = (height - usableHeight * scale) * .6
  return { usableHeight, backing, foreground, classic }
}

function fitFloor(role: 'title' | 'subtitle', { width, height }: CoverStyle['canvas']) {
  return role === 'title' ? Math.max(32, Math.ceil(Math.min(height * .045, width * .05))) : Math.max(24, Math.ceil(height * .033))
}

/** Native font metrics keep all existing text controls live; Pillow remains the formal renderer. */
function textLayout(context: CanvasRenderingContext2D | null, text: string, spec: CoverText, role: 'title' | 'subtitle', style: CoverStyle, fonts: readonly FontInfo[], title?: TextLayout, maxFontSize?: number): TextLayout {
  const font = fonts.find(font => font.fontId === spec.fontId && font.available)
  const family = font?.family ?? 'sans-serif'
  const weight = previewFontWeight(font?.style)
  const italic = /italic|oblique/i.test(font?.style ?? '') ? 'italic' : 'normal'
  const { width, height } = style.canvas
  const maxWidth = width * Math.min(style.textMaxWidth, 1 - style.safeInset * 2)
  const radius = spec.stroke.enabled ? Math.round(spec.stroke.widthPx) : 0
  const measure = (value: string, size: number) => {
    if (!context) return { advance: Array.from(value).length * size, left: 0, right: Array.from(value).length * size, top: 0, bottom: size }
    context.font = `${italic} ${weight} ${size}px ${JSON.stringify(family)}`
    context.textBaseline = 'top'
    const metrics = context.measureText(value)
    return { advance: metrics.width, left: -metrics.actualBoundingBoxLeft, right: metrics.actualBoundingBoxRight,
      top: -metrics.actualBoundingBoxAscent, bottom: metrics.actualBoundingBoxDescent }
  }
  let size = Math.max(1, Math.round(spec.fontSizePx))
  if (spec.sizeMode === 'classic-fit') {
    const longest = text.split('\n').sort((a, b) => measure(b, 32).advance - measure(a, 32).advance)[0] ?? ''
    size = role === 'title' ? Math.max(Math.floor(Math.min(maxWidth / Math.max(Array.from(longest.replace(/ /g, '')).length, 1), width * .28)), 48) : Math.floor(width * .076)
    const advance = measure(longest, size).advance
    if (advance > 0 && Math.abs(advance - maxWidth) > 2) size = Math.max(role === 'title' ? 24 : 18, Math.floor(size * maxWidth / advance))
  }
  const floor = style.overflow === 'fit-font' ? fitFloor(role, style.canvas) : 1
  const minimumSize = spec.sizeMode === 'manual' ? Math.min(size, floor) : floor
  if (maxFontSize !== undefined) size = Math.min(size, maxFontSize)
  const belowFloor = size < minimumSize
  size = Math.max(size, minimumSize)
  const explicitLines = text.split('\n')
  const maxLines = spec.sizeMode === 'classic-fit' ? Math.min(8, Math.max(spec.maxLines, explicitLines.length)) : spec.maxLines
  for (;;) {
    const lines = explicitLines.flatMap((paragraph) => {
      if (style.overflow !== 'wrap') return [paragraph]
      const wrapped: string[] = []; let line = ''
      for (const char of Array.from(paragraph)) {
        const trial = measure(line + char, size)
        if (line && !/\p{Mark}/u.test(char) && trial.right - trial.left + radius * 2 > maxWidth) {
          wrapped.push(line)
          line = char
        } else {
          line += char
        }
      }
      return [...wrapped, line]
    })
    const metrics = lines.map(text => ({ text, ...measure(text, size) }))
    const ink = metrics.filter(line => line.text.trim())
    const inkHeight = Math.max(...ink.map(m => m.bottom)) - Math.min(...ink.map(m => m.top)) + 2 * radius
    const step = Math.max(size, inkHeight) + spec.lineSpacingPx
    const visible = style.titleAnchor === 'visible-center' || role === 'subtitle' && style.subtitle.positionMode === 'absolute'
    const afterTitle = role === 'subtitle' && style.subtitle.positionMode === 'after-title' && title !== undefined
    const top = Math.min(...metrics.map((m, index) => m.top + index * step - radius))
    const bottom = Math.max(...metrics.map((m, index) => m.bottom + index * step + radius))
    // Keep the configured line-origin spacing; production previews use the renderer.
    let y = afterTitle ? title.lastY + Math.floor(title.size * style.subtitle.gapEm)
      : visible ? height * spec.y - (top + bottom) / 2 : Math.floor(height * spec.y) - Math.floor(size * .5)
    if (afterTitle && maxFontSize !== undefined && style.subtitle.gapEm > 0) y = Math.max(y, title.inkBottom + 1 - top)
    const factor = spec.align === 'left' ? 0 : spec.align === 'right' ? 1 : .5
    let overflow = belowFloor || lines.length > maxLines
    const positioned = metrics.map((m, index) => {
      const x = Math.round(visible || spec.align !== 'center'
        ? width * spec.x - m.left + radius - (m.right - m.left + 2 * radius) * factor
        : width * spec.x - m.advance * factor)
      const baseline = Math.round(y + index * step)
      if (m.text && (x + m.left - radius < width * style.safeInset || x + m.right + radius > width * (1 - style.safeInset)
        || baseline + m.top - radius < height * style.safeInset || baseline + m.bottom + radius > height * (1 - style.safeInset)
        || m.right - m.left + radius * 2 > maxWidth)) overflow = true
      return { text: m.text, x, y: baseline }
    })
    if (style.overflow !== 'fit-font' || !overflow || size <= minimumSize || lines.length > maxLines)
      return {
        size, family, weight, italic, lastY: Math.round(y + (lines.length - 1) * step),
        inkBottom: Math.round(y + bottom), overflow, missingFont: !font, lines: positioned,
      }
    size = Math.max(minimumSize, Math.floor(size * .9))
  }
}

function DraftCover({ style, content, fonts, fontStatus, portraitSrc, source, loaded, guides, label, context, t }: {
  style: CoverStyle
  content: Content
  fonts: readonly FontInfo[]
  portraitSrc: string
  source: ImageSize
  loaded: HTMLImageElement | undefined
  fontStatus: FontStatus
  guides: boolean
  label: string
  context: CanvasRenderingContext2D | null
  t: VideoSettingsProps['t']
}) {
  const id = useId()
  const { width, height } = style.canvas
  const geometry = backgroundGeometry(style, source)
  const primary = (cap?: number) => textLayout(context, content.title ?? '', style.title, 'title', style, fonts, undefined, cap)
  const secondary = (title: TextLayout) => {
    if (!style.subtitle.enabled || !content.subtitle) return undefined
    const proportional = style.overflow === 'fit-font' && style.title.sizeMode === 'classic-fit' &&
      style.subtitle.sizeMode === 'classic-fit' && style.title.fontSizePx > style.subtitle.fontSizePx
    const cap = proportional ? Math.min(title.size - 1, Math.max(fitFloor('subtitle', style.canvas),
      Math.floor(title.size * style.subtitle.fontSizePx / style.title.fontSizePx))) : undefined
    return textLayout(context, content.subtitle, style.subtitle, 'subtitle', style, fonts, title, cap)
  }
  let title = primary()
  let subtitle = secondary(title)
  if (style.overflow === 'fit-font' && style.title.sizeMode === 'classic-fit' && style.subtitle.positionMode === 'after-title') {
    const floor = fitFloor('title', style.canvas)
    while (!title.overflow && subtitle?.overflow && title.size > floor) {
      title = primary(Math.max(floor, Math.floor(title.size * .9)))
      subtitle = secondary(title)
    }
  }
  // Small native-canvas sampling only estimates the classic brightness threshold; it is never an exported image.
  const brightness = useMemo(() => {
    if (!loaded || !style.background.autoBrightness) return 1
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return 1
    for (const placement of geometry.classic ? [geometry.foreground] : [geometry.backing, geometry.foreground]) {
      ctx.drawImage(loaded, 0, 0, source.width, geometry.usableHeight, placement.x * 32 / width, placement.y * 32 / height,
        source.width * placement.scale * 32 / width, geometry.usableHeight * placement.scale * 32 / height)
    }
    const pixels = ctx.getImageData(0, 0, 32, 32).data
    const bytes = new DataView(pixels.buffer, pixels.byteOffset, pixels.byteLength)
    let luminance = 0
    for (let i = 0; i < bytes.byteLength; i += 4) {
      luminance += .299 * bytes.getUint8(i) + .587 * bytes.getUint8(i + 1) + .114 * bytes.getUint8(i + 2)
    }
    luminance /= 32 * 32
    return luminance < 125 ? Math.min(1.7, 128 / Math.max(luminance, 1)) : 1
  }, [loaded, style.background, source, width, height])
  const image = (placement: Placement) => <g transform={`translate(${placement.x} ${placement.y}) scale(${placement.scale})`}>
    <image href={portraitSrc} width={source.width} height={source.height} preserveAspectRatio="xMidYMid meet" clipPath={`url(#${id}-source)`} />
  </g>
  const text = (layout: TextLayout, spec: CoverText, role: string) => <g data-role={role} fontFamily={layout.family} fontSize={layout.size}
    fontWeight={layout.weight} fontStyle={layout.italic} fill={spec.color} stroke={spec.stroke.enabled ? spec.stroke.color : 'none'}
    strokeWidth={spec.stroke.enabled ? Math.round(spec.stroke.widthPx) * 2 : 0} paintOrder="stroke" strokeLinejoin="round">
    {layout.lines.map((line, index) => <text key={index} x={line.x} y={line.y} dominantBaseline="text-before-edge"
      // Match Canvas metrics; the shell's inherited CJK autospace is absent from measureText.
      style={{ fontFamily: JSON.stringify(layout.family), fontSize: layout.size, fontWeight: layout.weight, fontStyle: layout.italic,
        fontKerning: 'auto', letterSpacing: 0, wordSpacing: 0, textAnchor: 'start', textAutospace: 'no-autospace' }}>{line.text}</text>)}
  </g>
  return <>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label} style={{ display: 'block', width: '100%', height: 'auto', background: '#d0d3d8' }}>
      <defs>
        <clipPath id={`${id}-canvas`}><rect width={width} height={height} /></clipPath>
        <clipPath id={`${id}-source`}><rect width={source.width} height={geometry.usableHeight} /></clipPath>
        <filter id={`${id}-blur`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="30" /></filter>
        <linearGradient id={`${id}-gradient`} x1="0" x2="0" y1="0" y2="1">
          <stop offset={style.background.gradient.start} stopColor="black" stopOpacity="0" />
          <stop offset="1" stopColor="black" stopOpacity={style.background.gradient.strength / 255} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#${id}-canvas)`}>
        <g style={{ filter: `${brightness !== 1 ? `brightness(${brightness}) contrast(1.08) saturate(1.06) ` : ''}brightness(${style.background.brightness})` }}>
          {!geometry.classic && <g filter={`url(#${id}-blur)`}>{image(geometry.backing)}</g>}
          {image(geometry.foreground)}
        </g>
        {style.background.gradient.enabled && style.background.gradient.start < 1 && <rect width={width} height={height} fill={`url(#${id}-gradient)`} />}
        {fontStatus === 'ready' && !title.missingFont && text(title, style.title, 'title')}
        {fontStatus === 'ready' && subtitle && !subtitle.missingFont && text(subtitle, style.subtitle, 'subtitle')}
        {guides && <rect x={width * style.safeInset} y={height * style.safeInset} width={width * (1 - style.safeInset * 2)} height={height * (1 - style.safeInset * 2)} fill="none" stroke="#5682f2" strokeWidth="1" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />}
      </g>
    </svg>
    {fontStatus !== 'ready' ? <p role="status" className={css.muted}>{t(fontStatus === 'loading' ? 'resourcesLoading' : fontStatus === 'error' ? 'resourcesError' : 'resourcesNotLoaded')}</p>
      : title.missingFont || subtitle?.missingFont ? <p role="status" className={css.muted}>{t('missingFont')}</p>
        : (title.overflow || subtitle?.overflow) && <p role="status" className={css.muted}>{[title.overflow && t('mainTitle'), subtitle?.overflow && t('subTitle')].filter(Boolean).join(' / ')} · {t('coverFitAdjustment')}</p>}
  </>
}

export function CoverDraftPreview({
  current, adjacent, content, fonts, fontStatus, loadFonts, portraitSrc, t, currentOrientation, guides, onGuidesChange, busy,
}: {
  current: CoverStyle
  adjacent: CoverStyle | undefined
  content: Content
  fonts: readonly FontInfo[]
  portraitSrc: string
  fontStatus: FontStatus
  loadFonts: () => Promise<void>
  t: VideoSettingsProps['t']
  currentOrientation: Orientation
  guides: boolean
  onGuidesChange: (enabled: boolean) => void
  busy: boolean
}) {
  const [zoom, setZoom] = useState(false)
  const [image, setImage] = useState<HTMLImageElement>()
  const [loadedSource, setLoadedSource] = useState<string>()
  const [failedSource, setFailedSource] = useState<string>()
  const context = useMemo(() => document.createElement('canvas').getContext('2d'), [])
  const [, remeasure] = useReducer((revision: number) => revision + 1, 0)
  useEffect(() => {
    const available: { fonts?: FontFaceSet | null } = document
    const fonts = available.fonts
    if (!fonts) return
    fonts.addEventListener('loadingdone', remeasure)
    return () => { fonts.removeEventListener('loadingdone', remeasure) }
  }, [])
  useEffect(() => { if (fontStatus === 'unknown' && !busy) void loadFonts() }, [fontStatus, busy, loadFonts])
  useEffect(() => {
    let current = true
    setImage(undefined); setLoadedSource(undefined); setFailedSource(undefined)
    const image = new Image()
    image.onload = () => { if (current) { setImage(image); setLoadedSource(portraitSrc) } }
    image.onerror = () => { if (current) setFailedSource(portraitSrc) }
    image.src = portraitSrc
    return () => { current = false }
  }, [portraitSrc])
  const ready = loadedSource === portraitSrc && image !== undefined && image.naturalWidth > 0 && image.naturalHeight > 0
  // The bundled portrait is 3:4, so its first paint does not wait for an asynchronous Host call.
  const source = useMemo(
    () => ready ? { width: image.naturalWidth, height: image.naturalHeight } : { width: 1497, height: 1996 },
    [ready, image],
  )
  const failed = failedSource === portraitSrc
  const shared = { content, fonts, fontStatus, portraitSrc, source, loaded: ready ? image : undefined, guides, context, t }
  return <section className={css.card} aria-label={t('styleExample')}>
    <div className={css.toolbar}><h3>{t('styleExample')}</h3>
      <Button variant="ghost" disabled={!ready || failed} aria-pressed={zoom} onClick={() => { setZoom(!zoom) }}>{t(zoom ? 'fit' : 'original')}</Button>
    </div>
    <p className={css.muted}>{t('styleExampleHint')}</p>
    {failed ? <p role="alert" className={css.error}>{t('mediaFailed')}</p> : <>
      <div className={`${css.previewScroll} ${css.previewViewport}`} data-preview-size={zoom ? 'original' : 'fit'}>
        <div className={css.previewCanvas} style={{ '--preview-natural-width': `${current.canvas.width}px`, '--preview-aspect-ratio': current.canvas.width / current.canvas.height } as CSSProperties}>
          <DraftCover {...shared} style={current} label={`${t(currentOrientation === 'vertical' ? 'portrait' : 'landscape')} · ${t('styleExample')}`} />
        </div>
      </div>
      <div className={css.coverAdjacent}><h3>{t(currentOrientation === 'vertical' ? 'landscape' : 'portrait')}</h3>
        {adjacent ? <div style={{ width: `min(100%, ${110 * adjacent.canvas.width / adjacent.canvas.height}px)`, justifySelf: 'center' }}>
          <DraftCover {...shared} style={adjacent} label={`${t(currentOrientation === 'vertical' ? 'landscape' : 'portrait')} · ${t('styleExample')}`} />
        </div> : <p role="status" className={css.muted}>{t('readError')}</p>}
      </div>
    </>}
    <Checkbox label={t('guides')} checked={guides} disabled={busy} onChange={onGuidesChange} />
  </section>
}
