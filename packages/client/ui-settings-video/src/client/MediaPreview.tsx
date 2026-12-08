/** Displays renderer-produced media without reconstructing text or crop in CSS. */
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import type { ComponentProps, CSSProperties } from 'react'
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives'
import { PositionHandle, type Position } from './PositionHandle.tsx'
import css from './VideoSettings.module.css'

/** Display data projected from a successful, version-checked renderer result. */
export interface PreviewMedia {
  readonly id: string
  readonly src: string
  readonly kind: 'image' | 'video'
  readonly width: number
  readonly height: number
  readonly caption: string
}

/** Localized preview chrome; media captions remain owner-supplied content. */
export interface PreviewLabels {
  readonly title: string
  readonly empty: string
  readonly beforeLabel: string
  readonly afterLabel: string
  readonly before: string
  readonly after: string
  readonly thumbnail: string
  readonly original: string
  readonly fit: string
  readonly guides: string
  readonly failed: string
  readonly chooseImage: string
  readonly chooseVideo: string
  readonly chooseMedia: string
  readonly materialHint: string
}

/**
 * Show actual preview output and an optional previous output for comparison.
 * @param props - owner-validated media URLs and explicit user file selection.
 * @returns media preview controls.
 */
export function MediaPreview({ media, before, labels, guides, guideInset, handles, onTimeChange, onGuidesChange, onPickFile,
  accept, busy, hideThumbnail = false, hideOriginal = false }: {
  media: PreviewMedia | undefined
  before: PreviewMedia | undefined
  labels: PreviewLabels
  guides: boolean
  guideInset: { top: number; right: number; bottom: number; left: number } | undefined
  handles?: readonly {
    key: string
    position: Position
    label: string
    width: number
    height: number
    onCommit: (position: Position) => void
  }[]
  onTimeChange?: (seconds: number) => void
  onGuidesChange: (enabled: boolean) => void
  onPickFile?: ((file: File) => void) | undefined
  accept: 'image' | 'video' | 'both'
  busy: boolean
  hideOriginal?: boolean
  hideThumbnail?: boolean
}) {
  const id = useId()
  const root = useRef<HTMLElement>(null)
  const [wide, setWide] = useState(false)
  useEffect(() => {
    const node = root.current
    if (node === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => { setWide((entries[0]?.contentRect.width ?? 0) >= 520) })
    observer.observe(node)
    return () => { observer.disconnect() }
  }, [])
  const [zoom, setZoom] = useState<'fit' | 'original'>('fit')
  const [failedIds, setFailedIds] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => { setFailedIds(new Set()) }, [media?.id, before?.id])
  const [showBefore, setShowBefore] = useState(false)
  const displayed = showBefore && before !== undefined ? before : media
  const paired = wide && before !== undefined && media !== undefined
  const sides = paired ? [{ side: 'before', media: before }, { side: 'after', media }]
    : [{ side: showBefore && before !== undefined ? 'before' : 'after', media: displayed }]
  return <section ref={root} className={css.card} aria-labelledby={`${id}-heading`} aria-busy={busy}>
    <div className={css.toolbar}>
      <h3 id={`${id}-heading`}>{labels.title}</h3>
      {!hideOriginal && <Button variant="ghost" disabled={displayed === undefined} aria-pressed={zoom === 'original'}
        onClick={() => { setZoom(zoom === 'fit' ? 'original' : 'fit') }}>
        {zoom === 'fit' ? labels.original : labels.fit}
      </Button>}
    </div>
    {before !== undefined && !paired && <Button variant="outline" aria-pressed={showBefore}
      onClick={() => { setShowBefore(!showBefore) }}>{showBefore ? labels.after : labels.before}</Button>}
    <div className={css.comparison} data-paired={paired}>
      {sides.map(({ side, media: displayed }) => <div key={side} className={css.comparisonSide}>
        {before !== undefined && <h4>{side === 'before' ? labels.beforeLabel : labels.afterLabel}</h4>}
        {displayed === undefined ? <p className={css.muted}>{labels.empty}</p> : <>
          <div className={`${css.previewScroll} ${css.previewViewport}`} data-preview-size={zoom}>
            <div className={css.previewCanvas} style={{
              '--preview-natural-width': `${displayed.width}px`,
              '--preview-aspect-ratio': displayed.width / displayed.height,
            } as CSSProperties}>
              {displayed.kind === 'image'
                ? <img key={displayed.id} src={displayed.src} alt={displayed.caption}
                  width={displayed.width} height={displayed.height}
                  onError={() => { setFailedIds(current => new Set(current).add(side + ':' + displayed.id)) }} />
                : <PreviewVideo key={displayed.id} src={displayed.src} controls preload="metadata"
                  aria-label={displayed.caption}
                  onPlay={(event) => { root.current?.querySelectorAll('video').forEach((video) => {
                    if (video !== event.currentTarget && !video.paused) video.pause()
                  }) }} width={displayed.width} height={displayed.height}
                  onTimeUpdate={(event) => { if (side === 'after') onTimeChange?.(event.currentTarget.currentTime) }}
                  onError={() => { setFailedIds(current => new Set(current).add(side + ':' + displayed.id)) }} />}
              {guides && side === 'after' && guideInset !== undefined && <div className={css.guide} aria-hidden="true"
                style={{ top: `${guideInset.top}%`, right: `${guideInset.right}%`,
                  bottom: `${guideInset.bottom}%`, left: `${guideInset.left}%` }} />}
              {guides && side === 'after' && handles?.map(handle => <Fragment key={handle.key}>
                <div className={css.guide} aria-hidden="true" style={{ left: `${(handle.position.x - handle.width / 2) * 100}%`,
                  top: `${(handle.position.y - handle.height / 2) * 100}%`, width: `${handle.width * 100}%`, height: `${handle.height * 100}%` }} />
                <PositionHandle position={handle.position} label={handle.label} onCommit={handle.onCommit} disabled={busy} />
              </Fragment>)}
            </div>
          </div>
          {failedIds.has(side + ':' + displayed.id) && <p role="alert" className={css.error}>{labels.failed}</p>}
          <p className={css.muted}>{displayed.caption}</p>
          {!hideThumbnail && displayed.kind === 'image' && (!paired || side === 'after') && <figure className={css.previewScroll}>
            <img className={css.thumbnail} style={{ width: displayed.width / 4 }} src={displayed.src} alt={labels.thumbnail} />
            <figcaption className={css.muted}>{labels.thumbnail}</figcaption>
          </figure>}
        </>}
      </div>)}
    </div>
    {(guideInset !== undefined || (handles?.length ?? 0) > 0) && <Checkbox label={labels.guides} checked={guides} onChange={
      onGuidesChange} />}
    {onPickFile !== undefined && <div className={css.field}>
      <label htmlFor={`${id}-file`}>{accept === 'image' ? labels.chooseImage : accept === 'video' ? labels.chooseVideo : labels.chooseMedia}</label>
      <input id={`${id}-file`} type="file" accept={accept === 'image' ? 'image/*' : accept === 'video' ? 'video/*' : 'image/*,video/*'}
        aria-describedby={`${id}-material-hint`} disabled={busy} onChange={(event) => {
          const file = event.currentTarget.files?.[0]
          if (file !== undefined) onPickFile(file)
          event.currentTarget.value = ''
        }} />
      <span id={`${id}-material-hint`} className={css.muted}>{labels.materialHint}</span>
    </div>}
  </section>
}

/** Unmounting a narrow-screen side also stops its real media playback. */
function PreviewVideo(props: ComponentProps<'video'>) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current
    return () => { if (video !== null && !video.paused) video.pause() }
  }, [])
  return <video {...props} ref={ref} />
}
