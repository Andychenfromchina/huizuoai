/** Default video styles, preview and save actions in the native main panel. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Checkbox, Input, SegmentedControl, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DirectoryAccess } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { Clip, Content, CoverStyle, Preview, Source, Style, StylePatch, Target } from '@deepseek-ai/dsh-video-settings/types'
import type { VideoSettingsController } from './controller.ts'
import { CoverControls, SubtitleControls } from './StyleControls.tsx'
import { MediaPreview, type PreviewMedia } from './MediaPreview.tsx'
import { EditingControls } from './EditingControls.tsx'
import { measuredBoxes, positionPatch } from './preview-geometry.ts'
import type {} from './locales.ts'
import css from './VideoSettings.module.css'
import { videoErrorText } from './video-error-messages.ts'
import { SubtitleRatios, type SubtitleRatioWorkspace } from './SubtitleRatios.tsx'
import {DeliveryCheckPanel, type DeliveryCheckActions} from './DeliveryCheck.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** The existing local-material form retains its Host/profile scope. */
    'settings.video.localMaterials': { kind: 'single'; scope: 'root' }
  }
}

/** Plain actions and an observable bound by the framework into useVideoSettings. */
export interface VideoSettingsInjected {
  hooks: { videoSettings: VideoSettingsController['state'] }
  activate: () => Promise<void>
  deactivate: () => void
  refresh: () => Promise<void>
  loadFonts: () => Promise<void>
  select: (target: Target) => Promise<void>
  patch: (patch: StylePatch | ((style: Style) => StylePatch)) => Promise<void>
  reset: () => Promise<void>
  copy: (targets: Target[]) => Promise<void>
  preview: () => Promise<void>
  saveDefault: () => Promise<void>
  applyTask: () => Promise<void>
  setContent: (content: Content) => void
  setSource: (source: Source) => void
  setClip: (clip: Clip | undefined) => void
  loadMedia: (preview: Preview, side?: 'before' | 'after') => Promise<PreviewMedia>
  deliveryCheck: DeliveryCheckActions
  openAI: (signal: AbortSignal) => Promise<SessionReference>
  closeAI: () => Promise<void>
  upload: (file: File, signal: AbortSignal) => Promise<void>
  registerLeaveGuard?: (guard: () => boolean) => () => void
  hasUnsavedChanges?: () => boolean
  readSubtitleWorkspace?: () => SubtitleRatioWorkspace | undefined
  readCoverStyle?: (target: Extract<Target, { kind: 'cover' }>) => CoverStyle | undefined
}

/** Props are derived from the settings slot, locale and existing shared actions. */
export type VideoSettingsProps = PropsRuntime<'main'> & PropsLocale<'settings.video'>
  & PropsRenderSlots<'settings.video.localMaterials'> & InjectFace<VideoSettingsInjected>
  & { subtitleWorkspace?: SubtitleRatioWorkspace; close?: () => boolean }

/** Native main lifetime also owns all local-material buffers and leave guards. */
export function VideoSettingsPage(props: VideoSettingsProps & InjectFace<{ hooks: { memberAccess: HostObservable<DirectoryAccess> } }>) {
  const access = props.useMemberAccess(value => value)
  return access.allowed
    ? <VideoSettings key={JSON.stringify([access.generation, access.ownerKey])} {...props} />
    : <p role="status">{props.t('memberUnavailable')}</p>
}

/** @param props - framework-bound settings data and Host actions. @returns the feature page. */
export function VideoSettings(props: VideoSettingsProps) {
  const { t, useVideoSettings } = props
  const state = useVideoSettings(value => value)
  const pageStart=useRef(performance.now())
  useEffect(()=>{
    if(!state.pageTraceId)return
    const emit=(event:string,durationMs?:number):void=>console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:state.pageTraceId,page:'video-settings',event,elapsedMs:performance.now()-pageStart.current,...(durationMs===undefined?{}:{durationMs})}))
    emit('page-read-started');let observer:PerformanceObserver|undefined
    if(globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')){
      observer=new PerformanceObserver(list=>{for(const entry of list.getEntries())emit('page-long-task',entry.duration)})
      observer.observe({type:'longtask'})
    }
    return()=>{observer?.disconnect();emit('page-read-left')}
  },[state.pageTraceId])
  useLayoutEffect(()=>{
    if(state.pageTraceId&&state.styles)console.info('[HUIZUO_VIDEO_UI]',JSON.stringify({schemaVersion:1,correlationId:state.pageTraceId,page:'video-settings',event:'page-committed',elapsedMs:performance.now()-pageStart.current}))
  },[state.pageTraceId,state.styles,state.draft])

  const [media, setMedia] = useState<PreviewMedia>()
  const [adjacentMedia, setAdjacentMedia] = useState<PreviewMedia>()
  const [before, setBefore] = useState<PreviewMedia>()
  const [mediaError, setMediaError] = useState(false)
  const [guides, setGuides] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [copyOpen, setCopyOpen] = useState(false)
  const [copyTargets, setCopyTargets] = useState<Target[]>([])
  const [localMaterialsOpen, setLocalMaterialsOpen] = useState(false)
  const [localMaterialsVisited, setLocalMaterialsVisited] = useState(false)
  const videoPanel = useRef<HTMLDivElement>(null)
  const copyPanel = useRef<HTMLFieldSetElement>(null)
  const leaveGuard = useRef<() => boolean>(() => true)
  const previousPreview = useRef<string>()
  const currentMedia = useRef<{ media: PreviewMedia; sourceSha256: string; context: string | undefined }>()
  const draft = state.draft
  const target = draft?.target ?? { kind: 'subtitle' as const }
  const ratioWorkspace = target.kind === 'subtitle' ? props.readSubtitleWorkspace?.() ?? props.subtitleWorkspace : undefined
  // Editing preferences are settings-only, even if a restored draft has old preview data.
  const selectedPreview = target.kind === 'editing' ? undefined : draft?.preview
  const busy = state.busy || state.writeUncertain || state.error?.code === 'WRITE_UNCERTAIN'
  const subtitleSampleId = target.kind === 'subtitle' && target.ratio !== undefined && target.ratio !== '9:16'
    ? `classic-subtitle-sample-${target.ratio.replace(':', 'x')}` : 'classic-subtitle-sample'
  const subtitleSampleReady = state.sampleAvailability?.status === 'AVAILABLE'
    && state.samples.some(sample => sample.sampleId === subtitleSampleId && sample.kind === 'video')
  const subtitleSourceMismatch = target.kind === 'subtitle' && state.source !== undefined
    && (!('sampleId' in state.source) || state.source.sampleId !== subtitleSampleId || (state.source.frameSeconds ?? 0) !== 0)
  // A selected sample does not prove that an older/restored preview used it.
  const previewSourceAccepted = target.kind !== 'editing' && state.source !== undefined && state.clip === undefined
    && !state.externalPreview && state.previewInputVersion === state.inputVersion
    && (target.kind === 'subtitle' ? !subtitleSourceMismatch
      : 'sampleId' in state.source && state.source.sampleId === 'classic-cover-sample' && (state.source.frameSeconds ?? 0) === 0)

  useEffect(() => { void props.activate(); return props.deactivate }, [props.activate, props.deactivate])
  useEffect(() => { if (copyOpen) copyPanel.current?.focus() }, [copyOpen])
  useEffect(() => props.registerLeaveGuard?.(() => leaveGuard.current()), [props.registerLeaveGuard, state.identity?.ownerEpoch])
  useEffect(() => {
    if (localMaterialsOpen) videoPanel.current?.querySelectorAll<HTMLMediaElement>('video, audio').forEach(element => { element.pause() })
  }, [localMaterialsOpen])
  useEffect(() => {
    setMedia(undefined); setBefore(undefined); setSeconds(0); previousPreview.current = undefined; currentMedia.current = undefined
    setCopyOpen(false); setCopyTargets([]); setMediaError(false)
  }, [draft?.draftId, state.identity?.ownerEpoch])
  useEffect(() => {
    if (!previewSourceAccepted) {
      setMedia(undefined); setBefore(undefined); previousPreview.current = undefined; currentMedia.current = undefined
      return
    }
    if (selectedPreview == null || selectedPreview.previewId === previousPreview.current) return
    let current = true
    setMediaError(false)
    const context = !state.externalPreview && state.previewInputVersion === state.inputVersion
      ? JSON.stringify([state.source ?? null, state.clip ?? null]) : undefined
    void props.loadMedia(selectedPreview).then(next => {
      if (!current) return
      const previous = currentMedia.current
      const sameSource = context !== undefined && previous?.context === context
        && selectedPreview.sourceSha256.length > 0 && previous.sourceSha256 === selectedPreview.sourceSha256
      setBefore(sameSource ? previous?.media : undefined)
      setMedia(next)
      currentMedia.current = { media: next, sourceSha256: selectedPreview.sourceSha256, context }
      previousPreview.current = selectedPreview.previewId
    }).catch((_error: unknown) => { if (current) setMediaError(true) })
    return () => { current = false }
  }, [selectedPreview, props.loadMedia, draft?.draftId, state.identity?.ownerEpoch, state.externalPreview, state.previewInputVersion, state.inputVersion, state.source, state.clip, previewSourceAccepted])

  useEffect(() => {
    setAdjacentMedia(undefined)
    if (target.kind !== 'cover' || state.adjacentPreview === undefined) return
    let current = true
    void props.loadMedia(state.adjacentPreview).then(next => { if (current) setAdjacentMedia(next) })
      .catch((_error: unknown) => { if (current) setMediaError(true) })
    return () => { current = false }
  }, [state.adjacentPreview, props.loadMedia, target.kind, draft?.draftId, state.identity?.ownerEpoch])

  const labels = { beforeLabel: t('beforeLabel'), afterLabel: t('afterLabel'), title: t('preview'),
    empty: target.kind === 'subtitle' ? t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':subtitleSampleReady?'subtitleSampleReady':'subtitleSampleUnavailable') : t('emptyPreview'), before: t('before'), after: t('after'),
    thumbnail: t('thumbnail'), original: t('original'), fit: t('fit'), guides: t('guides'),
    failed: t('mediaFailed'), chooseImage: t('chooseImage'), chooseVideo: t('chooseVideo'), chooseMedia: t('chooseMedia'), materialHint: t('materialHint') }
  const platform = target.kind === 'cover' ? state.platforms.find(item => item.id === target.platform) : undefined
  const subtitleStyle = draft !== undefined && 'referenceCanvas' in draft.style ? draft.style : undefined
  const coverStyle = draft !== undefined && 'canvas' in draft.style ? draft.style : undefined
  const adjacentTarget = target.kind === 'cover' ? { ...target, orientation: target.orientation === 'vertical' ? 'horizontal' as const : 'vertical' as const } : undefined
  const coverSampleReady = state.sampleAvailability?.status === 'AVAILABLE'
    && state.samples.some(sample => sample.sampleId === 'classic-cover-sample' && sample.kind === 'image')
  const editingStyle = draft !== undefined && 'pace' in draft.style ? draft.style : undefined
  const hasWorkMusic = editingStyle?.audio.music.mode === 'selected'
  const errorText = videoErrorText(state.error)
  const conflictStyle = target.kind === 'subtitle' ? target.ratio === undefined || target.ratio === '9:16'
    ? state.conflict?.subtitle : state.conflict?.subtitleRatios?.[target.ratio]
    : target.kind === 'cover' ? state.conflict?.covers[target.platform]?.[target.orientation]
      : target.kind === 'editing' ? state.conflict?.editing : undefined
  const stale = selectedPreview != null && (selectedPreview.draftVersion !== draft?.version
    || (!state.externalPreview && state.previewInputVersion !== state.inputVersion))
  const needsCoverPreview = target.kind === 'cover' && (!previewSourceAccepted || stale || selectedPreview == null)
  useEffect(() => {
    if (!needsCoverPreview || busy || localMaterialsOpen || state.metadataRead !== undefined) return
    const timer = setTimeout(() => {
      if (!videoPanel.current?.querySelector('input:invalid')) void props.preview()
    }, 250)
    return () => { clearTimeout(timer) }
  }, [needsCoverPreview, draft?.draftId, draft?.version, state.identity?.ownerEpoch, state.inputVersion,
    busy, localMaterialsOpen, state.metadataRead, props.preview])
  const currentCoverPreview = target.kind === 'cover' && previewSourceAccepted && !stale
    && selectedPreview != null && selectedPreview.draftId === draft?.draftId
    && selectedPreview.target.kind === 'cover' && selectedPreview.target.platform === target.platform
    && selectedPreview.target.orientation === target.orientation && media?.id === selectedPreview.previewId
    ? media : undefined
  const currentAdjacentPreview = currentCoverPreview !== undefined && !state.adjacentPreviewStale
    && state.adjacentPreview?.target.kind === 'cover' && adjacentTarget !== undefined
    && state.adjacentPreview.target.platform === adjacentTarget.platform
    && state.adjacentPreview.target.orientation === adjacentTarget.orientation
    && state.adjacentPreview.sourceSha256 === selectedPreview?.sourceSha256
    && adjacentMedia?.id === state.adjacentPreview.previewId ? adjacentMedia : undefined
  const saved = draft !== undefined && !draft.dirty && !busy && state.error === undefined
    && state.savedDraft?.draftId === draft.draftId && state.savedDraft.version === draft.version
  const syntheticPreview = selectedPreview?.warnings.includes('SYNTHETIC_PREVIEW_NOT_ASR') === true
  const previewWarnings = [...new Set(selectedPreview?.warnings ?? [])].filter(warning => warning !== 'SYNTHETIC_PREVIEW_NOT_ASR'
    && !(syntheticPreview && warning === 'LOW_OR_MISSING_WORD_CONFIDENCE'))
  const previewStatus = state.previewing ? t('previewing') : stale ? t('previewPending') : undefined
  const draftStatus = draft?.dirty ? t('dirty') : saved ? t('saved') : t('ratioUnchanged')
  const validInputs = (): boolean => {
    const invalid = videoPanel.current?.querySelector<HTMLInputElement>('input:invalid')
    if (!invalid) return true
    // A folded field must be reachable when its unfinished value blocks an action.
    for (let parent = invalid.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === 'DETAILS') (parent as HTMLDetailsElement).open = true
    }
    setLocalMaterialsOpen(false)
    invalid.focus()
    invalid.reportValidity()
    return false
  }
  leaveGuard.current = (): boolean => {
    if (busy || state.error?.code === 'WRITE_UNCERTAIN') return false
    if (!validInputs()) return false
    if ((props.hasUnsavedChanges?.() ?? draft?.dirty) || videoPanel.current?.querySelector('input[data-uncommitted="true"]'))
      return window.confirm(t('discardChanges'))
    return true
  }
  return <section className={`${css.section} ${css.mainPage} ${target.kind === 'subtitle' ? css.subtitlePage : target.kind === 'cover' ? css.coverPage : target.kind === 'editing' ? css.editingPage : ''}`} aria-label={t('nav')} aria-busy={busy}>
    <div className={css.mainPanel}>
    <div className={css.mainHeader}>
    <SegmentedControl id="video-settings-module" className={css.moduleTabs} label={t('nav')} value={localMaterialsOpen ? 'localMaterials' : target.kind} disabled={busy}
      options={[{ value: 'subtitle' as const, label: t('subtitles') }, { value: 'cover' as const, label: t('covers'), disabled: state.platforms.length === 0 },
        { value: 'editing' as const, label: t('editing') }, { value: 'localMaterials' as const, label: t('localMaterials') }]}
      onChange={kind => {
        if (kind === 'localMaterials') {
          setLocalMaterialsVisited(true); setLocalMaterialsOpen(true)
          return
        }
        if (kind !== target.kind && !validInputs()) return
        setLocalMaterialsOpen(false)
        if (kind === target.kind) return
        const first = state.platforms[0]
        if (kind === 'subtitle' || kind === 'editing') void props.select({ kind })
        else if (first !== undefined) void props.select({ kind, platform: first.id, orientation: 'vertical' })
      }} />
      {props.close && <Button variant="ghost" onClick={props.close}>{t('backToWorkspace')}</Button>}
    </div>
    <div className={css.materialPanel} id="video-settings-module-localMaterials-panel" role="tabpanel" aria-labelledby="video-settings-module-localMaterials" hidden={!localMaterialsOpen}>
      {localMaterialsVisited && props.renderSlot('settings.video.localMaterials', {}, {
        fallback: <p role="status" className={css.muted}>{t('localMaterialsUnavailable')}</p>,
      })}
    </div>
    {/* Preserve local buffers and pending saves when either form is hidden by a tab change. */}
    <div ref={videoPanel} className={css.videoPanel} hidden={localMaterialsOpen}>
    <div className={css.videoScroll}>

    {conflictStyle !== undefined && <details className={css.card}><summary>{t('conflictSaved')}</summary>
      <p>{t('conflictHint')}</p>
      {'referenceCanvas' in conflictStyle
        ? <SubtitleControls fontStatus={state.fontStatus} onFontsOpen={()=>{void props.loadFonts()}} limits={state.limits} t={t} fonts={state.fonts} value={conflictStyle} disabled onChange={() => {}} />
        : 'canvas' in conflictStyle ? <CoverControls fontStatus={state.fontStatus} onFontsOpen={()=>{void props.loadFonts()}} limits={state.limits} t={t} fonts={state.fonts} value={conflictStyle} disabled onChange={() => {}} />
          : <EditingControls value={conflictStyle} t={t} disabled onChange={() => {}} />}
    </details>}
    {state.metadataRead?.state === 'slow' && <p role="status" className={css.muted}>{t('metadataSlow')} ({state.metadataRead.stage})</p>}
    {state.metadataRead?.state === 'error' && <div role="alert" className={css.error}>{t('metadataReadFailed')} ({state.metadataRead.stage})<Button variant="ghost" onClick={() => { void props.refresh() }}>{t('refresh')}</Button></div>}
    {draft === undefined && state.error === undefined && state.metadataRead?.state !== 'error' && <div className={css.loading} role="status" aria-label={t('working')}><StateDot state="ongoing" /></div>}
    <div id={`video-settings-module-${target.kind}-panel`} role="tabpanel" aria-labelledby={`video-settings-module-${target.kind}`}>
      <div id={target.kind === 'cover' ? `video-settings-platform-${target.platform}-panel` : undefined}
        role={target.kind === 'cover' ? 'tabpanel' : undefined} aria-labelledby={target.kind === 'cover' ? `video-settings-platform-${target.platform}` : undefined}>
      <div id={target.kind === 'cover' ? `video-settings-orientation-${target.orientation}-panel` : undefined}
        role={target.kind === 'cover' ? 'tabpanel' : undefined} aria-labelledby={target.kind === 'cover' ? `video-settings-orientation-${target.orientation}` : undefined}>
      {hasWorkMusic && <p role="alert" className={css.error}>{t('workMusicInDefaults')}</p>}
      <div className={`${css.body} ${target.kind === 'subtitle' ? css.subtitleBody : target.kind === 'cover' ? css.coverBody : target.kind === 'editing' ? css.editingBody : ''}`}>
        <div className={css.fields} key={`${state.identity?.ownerEpoch}:${draft?.draftId}:${state.resetVersion}`}>
          {target.kind === 'cover' && <div className={`${css.toolbar} ${css.coverToolbar}`}>
            <SegmentedControl id="video-settings-platform" label={t('platform')} value={target.platform} disabled={busy}
              options={state.platforms.map(item => ({ value: item.id, label: item.label }))}
              onChange={id => { if (validInputs()) void props.select({ ...target, platform: id }) }} />
            <SegmentedControl id="video-settings-orientation" label={t('orientation')} value={target.orientation} disabled={busy}
              options={[{ value: 'vertical' as const, label: t('portrait') }, { value: 'horizontal' as const, label: t('landscape') }]}
              onChange={orientation => { if (validInputs()) void props.select({ ...target, orientation }) }} />
            {platform?.covers[target.orientation].upload === false && <p className={css.muted}>{t('unusedUpload')}</p>}
          </div>}
          {subtitleStyle !== undefined && <SubtitleControls fontStatus={state.fontStatus} onFontsOpen={()=>{void props.loadFonts()}} limits={state.limits} t={t} fonts={state.fonts} value={subtitleStyle} disabled={busy} onChange={patch => { void props.patch(patch) }} />}
          {coverStyle !== undefined && <CoverControls fontStatus={state.fontStatus} onFontsOpen={()=>{void props.loadFonts()}} limits={state.limits} t={t} fonts={state.fonts} value={coverStyle} disabled={busy} onChange={patch => { void props.patch(patch) }}
            titleContent={<label className={css.field}>{t('mainTitle')}<Input value={state.content.title ?? ''} disabled={busy}
              onChange={event => { props.setContent({ ...state.content, title: event.currentTarget.value }) }} /></label>}
            subtitleContent={<label className={css.field}>{t('subTitle')}<Input value={state.content.subtitle ?? ''} disabled={busy || !coverStyle.subtitle.enabled}
              onChange={event => { props.setContent({ ...state.content, subtitle: event.currentTarget.value }) }} /></label>} />}
          {editingStyle !== undefined && <EditingControls value={editingStyle} t={t} disabled={busy}
            onChange={patch => { void props.patch(patch) }} />}
          {target.kind === 'editing' && <section className={css.editingSection} aria-label={t('editingLinks')}>
            <h3>{t('editingLinks')}</h3>
            <div className={css.editingLinks}>
              <Button variant="outline" disabled={busy} onClick={() => { if (validInputs()) void props.select({ kind: 'subtitle' }) }}>{t('openSubtitleSettings')}</Button>
              <Button variant="outline" disabled={busy || state.platforms.length === 0} onClick={() => {
                const first = state.platforms[0]
                if (first !== undefined && validInputs()) void props.select({ kind: 'cover', platform: first.id, orientation: 'vertical' })
              }}>{t('openCoverSettings')}</Button>
            </div>
          </section>}
          {target.kind === 'subtitle' && <div className={css.card}><label className={css.field}>{t('sampleText')}<Input value={state.content.subtitleText ?? ''}
            onChange={event => { props.setContent({ ...state.content, subtitleText: event.currentTarget.value }) }} /></label></div>}
        </div>
        {target.kind !== 'editing' && <div className={css.previewColumn}>
          {currentCoverPreview !== undefined && <MediaPreview media={currentCoverPreview} before={undefined}
            labels={{ ...labels, title: t('renderedPreview') }} guides={false} guideInset={undefined} onGuidesChange={setGuides}
            accept="image" busy={busy} hideThumbnail hideOriginal />}
          {target.kind === 'cover' && currentCoverPreview === undefined && <div className={css.card}>
            <h3>{t('renderedPreview')} · {t(target.orientation === 'vertical' ? 'portrait' : 'landscape')}</h3>
            <p role="status" className={css.muted}>{t(state.previewing ? 'previewing' : 'coverPreviewPending')}</p>
          </div>}
          {ratioWorkspace ? <SubtitleRatios workspace={ratioWorkspace} text={state.content.subtitleText ?? ''} disabled={busy} t={t}
            onSelect={ratio => {
              if (!validInputs()) return
              ratioWorkspace.select(ratio)
            }} /> : target.kind !== 'cover' && <MediaPreview media={previewSourceAccepted ? media : undefined} before={previewSourceAccepted ? before : undefined} labels={labels} guides={guides} onGuidesChange={setGuides}
            onTimeChange={setSeconds}
            handles={selectedPreview == null || draft === undefined || stale || media?.id !== selectedPreview.previewId ? []
              : measuredBoxes(selectedPreview, seconds).map(box => ({ key: `${draft.draftId}-${draft.version}-${box.role}`,
                position: { x: box.x, y: box.y }, width: box.width, height: box.height,
                label: t(box.role === 'title' ? 'mainTitle' : box.role === 'subtitle' ? 'subTitle' : 'subtitles'),
                onCommit: next => { void props.patch(positionPatch(draft, box, next)) } }))}
            guideInset={subtitleStyle !== undefined ? { top: 0, bottom: 0, left: subtitleStyle.safeLeft * 100, right: subtitleStyle.safeRight * 100 }
              : coverStyle === undefined ? undefined : { top: coverStyle.safeInset * 100, bottom: coverStyle.safeInset * 100, left: coverStyle.safeInset * 100, right: coverStyle.safeInset * 100 }}
            accept="video" busy={busy} />}
          {ratioWorkspace && !subtitleSampleReady && <p role="status" className={css.muted}>{t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':'subtitleSampleUnavailable')}</p>}
          {ratioWorkspace && previewSourceAccepted && media !== undefined && <MediaPreview media={media} before={before} labels={labels} guides={false} guideInset={undefined} accept="video" onGuidesChange={setGuides} onTimeChange={setSeconds} busy={busy} />}
          {media !== undefined && before === undefined && target.kind === 'subtitle' && <p className={css.muted}>{t('comparisonUnavailable')}</p>}
          {target.kind === 'cover' && !coverSampleReady && <p role="status" className={css.muted}>{t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':'coverSampleUnavailable')}</p>}
          {target.kind === 'cover' && <div className={css.coverAdjacent}>
            <h3>{t('renderedPreview')} · {t(target.orientation === 'vertical' ? 'landscape' : 'portrait')}</h3>
            {state.adjacentBusy ? <p role="status">{t('previewing')}</p>
              : state.adjacentFailed ? <p role="status" className={css.muted}>{t('previewError')}</p>
                : currentAdjacentPreview === undefined ? <p role="status" className={css.muted}>{t('coverPreviewPending')}</p>
                  : <img src={currentAdjacentPreview.src} alt={currentAdjacentPreview.caption} />}
          </div>}
          {syntheticPreview && <span className={css.muted}>{t('styleExample')}</span>}
          {previewWarnings.length > 0 && <p role="status" className={css.error}>{previewWarnings.map(warning =>
            warning === 'LOW_OR_MISSING_WORD_CONFIDENCE' ? t('wordConfidenceWarning') : warning).join(' · ')}</p>}
        </div>}
        <DeliveryCheckPanel api={props.deliveryCheck} />
      </div>
    </div>
      </div></div>
    {copyOpen && <fieldset ref={copyPanel} tabIndex={-1} className={`${css.card} ${css.copyTargets}`}><legend>{t('chooseTargets')}</legend>
      <p className={css.muted}>{t('copyHint')}</p><div className={css.copyOptions}>
      {state.platforms.flatMap(item => (['vertical', 'horizontal'] as const).map(orientation => ({ kind: 'cover' as const, platform: item.id, orientation, label: `${item.label} · ${t(orientation === 'vertical' ? 'portrait' : 'landscape')}` })))
        .filter(item => target.kind !== 'cover' || item.platform !== target.platform || item.orientation !== target.orientation)
        .map(item => <Checkbox key={`${item.platform}-${item.orientation}`} label={item.label}
          checked={copyTargets.some(value => value.kind === 'cover' && value.platform === item.platform && value.orientation === item.orientation)}
          onChange={checked => { setCopyTargets(previous => checked
            ? [...previous, { kind: 'cover', platform: item.platform, orientation: item.orientation }]
            : previous.filter(value => value.kind !== 'cover' || value.platform !== item.platform || value.orientation !== item.orientation)) }} />)}
      </div><Button disabled={busy || copyTargets.length === 0} onClick={() => { if (validInputs()) void props.copy(copyTargets) }}>{t('copy')}</Button>
    </fieldset>}
    </div>
    <footer className={css.footer}>
      <div className={css.footerStatus}>
    {state.error !== undefined && !(state.error.code === 'READ_FAILED' && state.metadataRead?.state === 'error') && !(target.kind === 'editing' && ['RENDER_FAILED', 'DURATION_UNACHIEVABLE', 'CLIP_EDGE_CROSSES_WORD'].includes(state.error.code)) && <div role="alert" className={css.error}>
      {errorText}<Button variant="ghost" onClick={() => { void props.refresh() }}>{t('refresh')}</Button>
    </div>}
    {target.kind !== 'editing' && mediaError && <p role="alert" className={css.error}>{t('mediaFailed')}</p>}
      {draft !== undefined && <span role="status" className={css.muted}>{[draftStatus, previewStatus].filter(Boolean).join(' · ')}
        {ratioWorkspace && !ratioWorkspace.saveDefault && <small className={css.saveUnavailable}>{t('ratioSaveUnavailable')}</small>}</span>}
      </div>
      <div className={css.footerActions}>
      <Button variant="ghost" disabled={busy || draft === undefined} onClick={() => { void props.reset() }}>{t(target.kind === 'subtitle' ? 'resetSubtitle' : target.kind === 'editing' ? 'resetEditing' : 'resetCover')}</Button>
      {target.kind === 'cover' && <Button variant="outline" disabled={busy} onClick={() => { setCopyOpen(!copyOpen) }}>{t('copy')}</Button>}
      {target.kind !== 'editing' && <Button variant="outline" disabled={busy || state.previewing || draft === undefined || state.resourceStatus==='loading'} onClick={() => {
        if (!validInputs()) return
        void props.preview()
      }}>{t('preview')}</Button>}
      <Button disabled={busy || draft === undefined || (props.readSubtitleWorkspace !== undefined && target.kind === 'subtitle' && !ratioWorkspace) || hasWorkMusic || state.error?.code === 'WRITE_UNCERTAIN' || (!!ratioWorkspace && (!ratioWorkspace.saveDefault || state.error !== undefined))} onClick={() => {
        if (!validInputs()) return
        if (ratioWorkspace) { void ratioWorkspace.saveDefault?.(ratioWorkspace.selected); return }
        void props.saveDefault()
      }}>{t('saveDefault')}</Button>
      </div>
    </footer>
    </div>
    </div>
  </section>
}

