/** Default video styles, preview and save actions in the native main panel. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button, Checkbox, Input, SegmentedControl, StateDot } from '@deepseek-ai/dsh-client-ui-primitives'
import type { DirectoryAccess } from '@deepseek-ai/dsh-client-ui-workspace/client'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { Clip, Content, CoverStyle, Preview, Source, Style, StylePatch, Target, TaskDefaults, TaskDefaultsInput, TaskSetupOptions } from '@deepseek-ai/dsh-video-settings/types'
import type { VideoSettingsController } from './controller.ts'
import { CoverControls, SubtitleControls } from './StyleControls.tsx'
import { MediaPreview, type PreviewMedia } from './MediaPreview.tsx'
import { CoverDraftPreview } from './CoverDraftPreview.tsx'
import portraitSrc from './portrait.ts'
import { EditingControls } from './EditingControls.tsx'
import { measuredBoxes, positionPatch } from './preview-geometry.ts'
import type {} from './locales.ts'
import css from './VideoSettings.module.css'
import { videoErrorText } from './video-error-messages.ts'
import { SubtitleRatios, type SubtitleRatioWorkspace } from './SubtitleRatios.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface SlotMap {
    /** The existing local-material form retains its Host/profile scope. */
    'settings.video.localMaterials': { kind: 'single'; scope: 'root' }
  }
}

/** Plain actions and an observable bound by the framework into useVideoSettings. */
export interface VideoSettingsInjected extends TaskDefaultsActions {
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
  const taskSetupStatus = useRef({ dirty: false, busy: false, uncertain: false })
  const updateTaskSetupStatus = useCallback((status: { dirty: boolean; busy: boolean; uncertain: boolean }) => { taskSetupStatus.current = status }, [])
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
  }, [state.adjacentPreview, props.loadMedia, target.kind])

  const labels = { beforeLabel: t('beforeLabel'), afterLabel: t('afterLabel'), title: t('preview'),
    empty: target.kind === 'subtitle' ? t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':subtitleSampleReady?'subtitleSampleReady':'subtitleSampleUnavailable') : t('emptyPreview'), before: t('before'), after: t('after'),
    thumbnail: t('thumbnail'), original: t('original'), fit: t('fit'), guides: t('guides'),
    failed: t('mediaFailed'), chooseImage: t('chooseImage'), chooseVideo: t('chooseVideo'), chooseMedia: t('chooseMedia'), materialHint: t('materialHint') }
  const platform = target.kind === 'cover' ? state.platforms.find(item => item.id === target.platform) : undefined
  const subtitleStyle = draft !== undefined && 'referenceCanvas' in draft.style ? draft.style : undefined
  const coverStyle = draft !== undefined && 'canvas' in draft.style ? draft.style : undefined
  const adjacentTarget = target.kind === 'cover' ? { ...target, orientation: target.orientation === 'vertical' ? 'horizontal' as const : 'vertical' as const } : undefined
  const adjacentStyle = adjacentTarget === undefined ? undefined : props.readCoverStyle?.(adjacentTarget)
    ?? state.styles?.covers[adjacentTarget.platform]?.[adjacentTarget.orientation]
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
    if (busy || taskSetupStatus.current.busy || taskSetupStatus.current.uncertain || state.error?.code === 'WRITE_UNCERTAIN') return false
    if (!validInputs()) return false
    if (taskSetupStatus.current.dirty || (props.hasUnsavedChanges?.() ?? draft?.dirty) || videoPanel.current?.querySelector('input[data-uncommitted="true"]'))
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
    {state.identity && props.readTaskDefaults && <TaskDefaultsSettings key={state.identity.ownerEpoch}
      ownerEpoch={state.identity.ownerEpoch} readTaskDefaults={props.readTaskDefaults} saveTaskDefaults={props.saveTaskDefaults}
      revokeTaskDefaults={props.revokeTaskDefaults} pickTaskDirectory={props.pickTaskDirectory}
      subscribeTaskSetupOptions={props.subscribeTaskSetupOptions} onStatusChange={updateTaskSetupStatus} />}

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
          {ratioWorkspace ? <SubtitleRatios workspace={ratioWorkspace} text={state.content.subtitleText ?? ''} disabled={busy} t={t}
            onSelect={ratio => {
              if (!validInputs()) return
              ratioWorkspace.select(ratio)
            }} /> : target.kind === 'cover' && coverStyle !== undefined ? <CoverDraftPreview current={coverStyle} adjacent={adjacentStyle}
              content={state.content} fonts={state.fonts} fontStatus={state.fontStatus} loadFonts={props.loadFonts} portraitSrc={portraitSrc} t={t} currentOrientation={target.orientation}
              guides={guides} onGuidesChange={setGuides} busy={busy} /> : <MediaPreview media={previewSourceAccepted ? media : undefined} before={previewSourceAccepted ? before : undefined} labels={labels} guides={guides} onGuidesChange={setGuides}
            onTimeChange={setSeconds}
            handles={selectedPreview == null || draft === undefined || stale || media?.id !== selectedPreview.previewId ? []
              : measuredBoxes(selectedPreview, seconds).map(box => ({ key: `${draft.draftId}-${draft.version}-${box.role}`,
                position: { x: box.x, y: box.y }, width: box.width, height: box.height,
                label: t(box.role === 'title' ? 'mainTitle' : box.role === 'subtitle' ? 'subTitle' : 'subtitles'),
                onCommit: next => { void props.patch(positionPatch(draft, box, next)) } }))}
            guideInset={subtitleStyle !== undefined ? { top: 0, bottom: 0, left: subtitleStyle.safeLeft * 100, right: subtitleStyle.safeRight * 100 }
              : coverStyle === undefined ? undefined : { top: coverStyle.safeInset * 100, bottom: coverStyle.safeInset * 100, left: coverStyle.safeInset * 100, right: coverStyle.safeInset * 100 }}
            hideThumbnail={target.kind === 'cover'} accept={target.kind === 'cover' ? 'both' : 'video'} busy={busy} />}
          {ratioWorkspace && !subtitleSampleReady && <p role="status" className={css.muted}>{t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':'subtitleSampleUnavailable')}</p>}
          {ratioWorkspace && previewSourceAccepted && media !== undefined && <MediaPreview media={media} before={before} labels={labels} guides={false} guideInset={undefined} accept="video" onGuidesChange={setGuides} onTimeChange={setSeconds} busy={busy} />}
          {media !== undefined && before === undefined && target.kind === 'subtitle' && <p className={css.muted}>{t('comparisonUnavailable')}</p>}
          {target.kind === 'cover' && previewSourceAccepted && media !== undefined && <MediaPreview media={media} before={undefined}
            labels={{ ...labels, title: [t('renderedPreview'), stale ? t('previewPending') : undefined].filter(Boolean).join(' · ') }} guides={false} guideInset={undefined} onGuidesChange={setGuides}
            accept="image" busy={busy} hideThumbnail hideOriginal />}
          {target.kind === 'cover' && !coverSampleReady && <p role="status" className={css.muted}>{t(state.resourceStatus==='unknown'?'resourcesNotLoaded':state.resourceStatus==='loading'?'resourcesLoading':state.resourceStatus==='error'?'resourcesError':'coverSampleUnavailable')}</p>}
          {target.kind === 'cover' && (state.adjacentBusy || state.adjacentFailed || adjacentMedia !== undefined) && <div className={css.coverAdjacent}>
            <h3>{t('renderedPreview')} · {t(target.orientation === 'vertical' ? 'landscape' : 'portrait')}</h3>
            {state.adjacentBusy ? <p role="status">{t('previewing')}</p>
              : state.adjacentFailed || adjacentMedia === undefined ? <p role="status" className={css.muted}>{t('previewError')}</p>
                : <img src={adjacentMedia.src} alt={adjacentMedia.caption} />}
            {!state.adjacentBusy && adjacentMedia !== undefined && state.adjacentPreviewStale === true
              && <p role="status" className={css.muted} style={{ gridColumn: 2 }}>{t('previewStale')}</p>}
          </div>}
          {syntheticPreview && <span className={css.muted}>{t('styleExample')}</span>}
          {previewWarnings.length > 0 && <p role="status" className={css.error}>{previewWarnings.map(warning =>
            warning === 'LOW_OR_MISSING_WORD_CONFIDENCE' ? t('wordConfidenceWarning') : warning).join(' · ')}</p>}
        </div>}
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


type TaskDefaultsView = { taskDefaults: TaskDefaults; taskSetupOptions?: TaskSetupOptions; mediaReadiness?: unknown }
export interface TaskDefaultsActions {
  readTaskDefaults?: ((options: { includeMediaReadiness?: true }, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined
  saveTaskDefaults?: ((settings: TaskDefaultsInput, expectedRevision: string, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined
  revokeTaskDefaults?: ((expectedRevision: string, signal: AbortSignal) => Promise<TaskDefaultsView>) | undefined
  pickTaskDirectory?: ((signal: AbortSignal) => Promise<string | null>) | undefined
  subscribeTaskSetupOptions?: ((listener: () => void) => () => void) | undefined
}
const taskInput = (value: TaskDefaults): TaskDefaultsInput => ({
  enabled: value.enabled, materials: { ...value.materials }, output: { ...value.output },
  accounts: value.accounts.map(row => ({ ...row })), budget: { ...value.budget },
  publication: { platforms: [...value.publication.platforms], visibility: value.publication.visibility.map(row => ({ ...row })) },
  roleRights: value.roleRights.map(row => ({ ...row })), aiDisclosureAcknowledged: value.aiDisclosureAcknowledged,
})
const budgetFields = { perTask: 'perTaskUnits', perDay: 'perDayUnits', perMonth: 'perMonthUnits' } as const
type BudgetInputs = Record<keyof typeof budgetFields, string>
function moneyInput(text: string): string | null | undefined {
  if (!text.trim()) return null
  if (!/^[0-9]{1,18}(?:\.[0-9]{1,6})?$/.test(text)) return undefined
  const [whole, fraction = ''] = text.split('.')
  return (BigInt(whole!) * 1000000n + BigInt(fraction.padEnd(6, '0'))).toString()
}
function moneyText(units: string | null): string {
  if (units === null) return ''
  const n = BigInt(units), fraction = (n % 1000000n).toString().padStart(6, '0').replace(/0+$/, '')
  return (n / 1000000n).toString() + (fraction ? '.' + fraction : '')
}
const budgetInputs = (value: TaskDefaultsInput): BudgetInputs => ({
  perTask: moneyText(value.budget.perTaskUnits), perDay: moneyText(value.budget.perDayUnits), perMonth: moneyText(value.budget.perMonthUnits),
})
const setupError = (reason: unknown): string => {
  const code = reason instanceof Error ? reason.message : ''
  const messages: Record<string, string> = {
    MEMBER_CHANGED: '登录状态已变化，请在当前账号下重新读取设置。',
    TASK_DEFAULTS_CONFLICT: '设置已被其他页面修改。你的填写已保留，请重新读取已保存设置后核对。',
    TASK_DEFAULTS_INVALID: '设置中有不完整或无效的值，请检查后保存。',
    TASK_DEFAULTS_UNAVAILABLE: '一次设置暂不可用，请重新读取。',
    TASK_SETUP_OPTIONS_CHANGED: '平台或角色目录已变化，当前填写已保留，请重新读取后核对。',
  }
  return messages[code] ?? '操作结果未确认。你的填写已保留，请先重新读取已保存设置，避免重复提交。'
}
const knownRecord = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const readinessReason = (code: unknown): string => {
  const messages: Record<string, string> = {
    MEDIA_MACOS_REQUIRED: '需要 macOS', MEDIA_NATIVE_ARM64_REQUIRED: '请使用原生 Apple Silicon 版本',
    MEDIA_OS_VERSION_UNKNOWN: '系统版本未确认', MEDIA_MACOS_13_REQUIRED: '需要 macOS 13 或更高版本',
    ASR_MACOS_14_REQUIRED: '语音识别需要 macOS 14 或更高版本',
    MEDIA_DIRECTORY_NOT_CONFIGURED: '尚未选择目录', MEDIA_DIRECTORY_UNAVAILABLE: '目录无法访问，请检查系统授权',
    MEDIA_DIRECTORY_CHANGED: '目录已变化，请重新选择', INSTALLED_ASR_DEPENDENCY_UNBOUND: '语音识别组件尚未核验',
    EDIT_DISK_SPACE_LOW: '磁盘可用空间不足', EDIT_DISK_SPACE_CHECK_FAILED: '磁盘空间尚未核验',
  }
  return typeof code === 'string' ? messages[code] ?? '检查未通过，请保留原记录并联系维护。' : ''
}
/** Read-only setup evidence; installation, inference and per-task disk checks stay distinct. */
export function MediaReadinessDetails({ value }: { value: unknown }) {
  const view = knownRecord(value)
  if (view.schemaVersion !== 1) return <p role="status">环境尚未检查。</p>
  const platform = knownRecord(view.platform), deps = knownRecord(view.dependencies), disk = knownRecord(view.disk)
  const state = (item: Record<string, unknown>) => item.state === 'READY' ? '可用' : item.state === 'NOT_CONFIGURED' ? '未设置' : '不可用'
  return <div aria-label="环境检查结果">
    {([['installation', '安装'], ['asr', '语音识别']] as const).map(([key, label]) => {
      const item = knownRecord(platform[key])
      return <p key={key}>{label}：{state(item)}（{key === 'installation' ? 'macOS 13 或更高版本' : 'macOS 14 或更高版本'}）{item.code ? '；' + readinessReason(item.code) : ''}</p>
    })}
    <p>语音识别组件：{state(deps)}。本项检查不代表已经完成真实语音识别。</p>
    {(Array.isArray(view.directories) ? view.directories : []).map((raw, index) => {
      const row = knownRecord(raw), label = row.role === 'materials' ? '素材目录' : row.role === 'output' ? '输出目录' : row.role === 'storage' ? '临时存储' : '目录'
      return <p key={index}>{label}：{state(row)}{row.code ? '；' + readinessReason(row.code) : ''}</p>
    })}
    <p>磁盘检查：{state(disk)}。建议保留 100 GB 可用空间{disk.targetMet === true ? '，本次检查达到建议值' : disk.targetMet === false ? '，本次检查未达到建议值' : '，目前未确认'}。</p>
    {(Array.isArray(disk.volumes) ? disk.volumes : []).map((raw, index) => {
      const volume = knownRecord(raw), bytes = volume.freeBytes
      const free = typeof bytes === 'string' && /^[0-9]{1,30}$/.test(bytes) ? BigInt(bytes) : undefined
      const hundredths = free === undefined ? undefined : free * 100n / 1000000000n
      return <p key={index}>磁盘 {index + 1} 当前可用：{hundredths === undefined ? '未确认' : `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')} GB`}</p>
    })}
    <p>每次任务写入前仍会按实际素材、临时文件和输出需求检查空间。</p>
  </div>
}

/** One saved member setting, CAS writes, explicit readback after uncertain outcomes. */
export function TaskDefaultsSettings(props: TaskDefaultsActions & {
  ownerEpoch: string; onStatusChange?: (status: { dirty: boolean; busy: boolean; uncertain: boolean }) => void
}) {
  const [view, setView] = useState<TaskDefaultsView>()
  const [options, setOptions] = useState<TaskSetupOptions>()
  const [draft, setDraft] = useState<TaskDefaultsInput>()
  const [amounts, setAmounts] = useState<BudgetInputs>({ perTask: '', perDay: '', perMonth: '' })
  const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false)
  const [message, setMessage] = useState<string>(), [readiness, setReadiness] = useState<unknown>()
  const operation = useRef<AbortController>(), mounted = useRef(false)
  const optionsGeneration = useRef(0)
  const generation = useRef(0), current = useRef({ draft, amounts, ownerEpoch: props.ownerEpoch })
  current.current = { draft, amounts, ownerEpoch: props.ownerEpoch }
  const values = draft && { ...draft, budget: { ...draft.budget,
    perTaskUnits: moneyInput(amounts.perTask), perDayUnits: moneyInput(amounts.perDay), perMonthUnits: moneyInput(amounts.perMonth) } }
  const valid = values && Object.values(budgetFields).every(key => values.budget[key] !== undefined)
  const dirty = !!view && !!values && JSON.stringify(values) !== JSON.stringify(taskInput(view.taskDefaults))
  useEffect(() => { props.onStatusChange?.({ dirty, busy, uncertain }) }, [dirty, busy, uncertain, props.onStatusChange])
  useEffect(() => props.subscribeTaskSetupOptions?.(() => {
    optionsGeneration.current++; setOptions(undefined)
  }), [props.subscribeTaskSetupOptions])
  const read = async (inspect = false) => {
    if (operation.current || !props.readTaskDefaults) return
    const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch
    const optionsVersion = optionsGeneration.current
    operation.current = control; setBusy(true); setMessage(undefined); setOptions(undefined)
    const before = current.current.draft
    try {
      const result = await props.readTaskDefaults(inspect ? { includeMediaReadiness: true } : {},
        AbortSignal.any([control.signal, AbortSignal.timeout(45000)]))
      if (!mounted.current || control.signal.aborted || generation.current !== sequence || current.current.ownerEpoch !== owner) return
      if (optionsGeneration.current !== optionsVersion) throw Error('TASK_SETUP_OPTIONS_CHANGED')
      setView(result); setUncertain(false)
      setOptions(result.taskSetupOptions)
      if (inspect) setReadiness(result.mediaReadiness)
      // Explicit readback updates CAS without discarding the user's unsaved fields.
      if (!before) { setDraft(taskInput(result.taskDefaults)); setAmounts(budgetInputs(result.taskDefaults)) }
      setMessage(before ? '已重新读取保存值；当前填写已保留，请核对后保存。' : undefined)
    } catch (reason) {
      if (mounted.current && !control.signal.aborted && generation.current === sequence) setMessage(setupError(reason))
    } finally {
      if (operation.current === control) { operation.current = undefined; if (mounted.current) setBusy(false) }
    }
  }
  useEffect(() => {
    mounted.current = true; setView(undefined); setDraft(undefined); setUncertain(false); setReadiness(undefined); setOptions(undefined)
    current.current.draft = undefined
    void read()
    return () => { mounted.current = false; generation.current++; operation.current?.abort(); operation.current = undefined }
  }, [props.ownerEpoch, props.readTaskDefaults])
  const write = async (revoke: boolean) => {
    if (!mounted.current || operation.current || uncertain || !view || !draft || !values || (!revoke && (!valid || !dirty))) return
    const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch
    operation.current = control; setBusy(true); setMessage(undefined)
    try {
      const signal = AbortSignal.any([control.signal, AbortSignal.timeout(45000)])
      const result = revoke
        ? await props.revokeTaskDefaults?.(view.taskDefaults.revision, signal)
        : await props.saveTaskDefaults?.(values as TaskDefaultsInput, view.taskDefaults.revision, signal)
      if (!mounted.current || control.signal.aborted || sequence !== generation.current || current.current.ownerEpoch !== owner) return
      if (!result) throw Error('TASK_DEFAULTS_UNAVAILABLE')
      setView(result); setReadiness(undefined)
      if (revoke) setDraft(value => value && ({ ...value, enabled: false }))
      else { setDraft(taskInput(result.taskDefaults)); setAmounts(budgetInputs(result.taskDefaults)) }
      setMessage(revoke ? '已撤销默认授权，原设置值保留。已提交的远端任务仍需按原记录查询。' : '设置已保存。')
    } catch (reason) {
      if (mounted.current && !control.signal.aborted && sequence === generation.current) {
        setUncertain(true); setMessage(setupError(reason))
      }
    } finally {
      if (operation.current === control) { operation.current = undefined; if (mounted.current) setBusy(false) }
    }
  }
  const choose = async (key: 'materials' | 'output') => {
    if (operation.current || !props.pickTaskDirectory || !draft) return
    const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch
    operation.current = control; setBusy(true)
    try {
      const directory = await props.pickTaskDirectory(control.signal)
      if (mounted.current && !control.signal.aborted && sequence === generation.current && current.current.ownerEpoch === owner && directory)
        setDraft(value => value && ({ ...value, [key]: { directory, permissionRef: null } }))
    } catch (reason) {
      if (mounted.current && !control.signal.aborted && sequence === generation.current) setMessage(setupError(reason))
    } finally {
      if (operation.current === control) { operation.current = undefined; if (mounted.current) setBusy(false) }
    }
  }
  if (!draft || !view) return <section className={css.card} aria-label="一次设置">
    <h3>一次设置</h3><p role="status">{message ?? '正在读取当前账号的设置…'}</p>
    <button type="button" disabled={busy || !props.readTaskDefaults} onClick={() => read()}>重新读取已保存设置</button>
  </section>
  const change = (patch: Partial<TaskDefaultsInput>) => { if (!busy && !uncertain) setDraft(value => value && ({ ...value, ...patch })) }
  const platforms = [...new Set([...(options?.platforms?.map(row => row.id) ?? []), ...draft.accounts.map(row => row.platform), ...draft.publication.platforms])]
  const roles = [...new Set([...(options?.roles?.map(row => row.id) ?? []), ...draft.roleRights.map(row => row.roleId)])]
  return <details className={css.card} open aria-label="一次设置">
    <summary>一次设置</summary>
    <p>当前登录账号的素材、预算与使用偏好。视频字幕、封面和剪辑默认值使用本页已有设置。</p>
    <fieldset disabled={busy || uncertain}>
      <label><input type="checkbox" name="enabled" checked={draft.enabled} onChange={event => change({ enabled: event.target.checked })} />启用一句话任务默认设置</label>
      {(['materials', 'output'] as const).map(key => <div className={css.field} key={key}>
        <span>{key === 'materials' ? '素材目录' : '输出目录'}：{draft[key].directory ?? '未选择'}</span>
        <button type="button" disabled={!props.pickTaskDirectory} onClick={() => choose(key)}>选择{key === 'materials' ? '素材' : '输出'}目录</button>
        <button type="button" disabled={!draft[key].directory} onClick={() => change({ [key]: { directory: null, permissionRef: null } })}>清除目录</button>
      </div>)}
      <p>选择目录后请检查访问权限；系统授权可能变化，实际任务还会重新核验。</p>
      {(Object.keys(budgetFields) as (keyof BudgetInputs)[]).map(key => <label className={css.field} key={key}>
        {key === 'perTask' ? '单次预算' : key === 'perDay' ? '每日预算' : '每月预算'}（元，留空为未设置）
        <input name={key} inputMode="decimal" value={amounts[key]} aria-invalid={moneyInput(amounts[key]) === undefined}
          onChange={event => { if (!busy && !uncertain) setAmounts(value => ({ ...value, [key]: event.target.value })) }} />
      </label>)}
      <label className={css.field}>预算时区<input name="timeZone" value={draft.budget.timeZone ?? ''} placeholder="未设置"
        onChange={event => change({ budget: { ...draft.budget, timeZone: event.target.value || null } })} /></label>
      <h4>账号与发布偏好</h4>
      {options?.platforms == null ? <p role="status">平台列表暂不可用，已有选择保留。</p>
        : options.platforms.length === 0 && <p role="status">暂无可用平台，已有选择保留。</p>}
      {platforms.map(id => {
        const supported = options?.platforms?.find(row => row.id === id), account = draft.accounts.find(row => row.platform === id)
        const selected = draft.publication.platforms.includes(id), visibility = draft.publication.visibility.find(row => row.platform === id)
        return <fieldset key={id}><legend>{supported?.label ?? id + '（当前不可用）'}</legend>
          <label>账号稳定 ID<input name={'account-' + id} value={account?.accountId ?? ''} disabled={!supported} onChange={event => change({
            accounts: [...draft.accounts.filter(row => row.platform !== id), ...(event.target.value ? [{ platform: id, accountId: event.target.value }] : [])],
          })} /></label>
          <label><input type="checkbox" name={'publication-' + id} checked={selected} disabled={!supported?.visibility.length && !selected} onChange={event => change({
            publication: { platforms: event.target.checked ? [...draft.publication.platforms, id] : draft.publication.platforms.filter(value => value !== id),
              visibility: draft.publication.visibility.filter(row => row.platform !== id) },
          })} />默认发布到此平台</label>
          <label>可见范围<select name={'visibility-' + id} value={visibility?.value ?? ''} disabled={!supported || !selected} onChange={event => change({
            publication: { ...draft.publication, visibility: [...draft.publication.visibility.filter(row => row.platform !== id),
              ...(event.target.value ? [{ platform: id, value: event.target.value as 'PUBLIC' | 'ONLY_SELF' }] : [])] },
          })}><option value="">未设置</option>{visibility && !supported?.visibility.includes(visibility.value) && <option value={visibility.value} disabled>原选择（当前不可用）</option>}
            {supported?.visibility.map(value => <option key={value} value={value}>{value === 'PUBLIC' ? '公开' : '仅自己可见'}</option>)}</select></label>
        </fieldset>
      })}
      <p>账号 ID 用于识别账号，不代表已登录。实际任务会核验账号；明确说“先不发布”会覆盖默认发布偏好。</p>
      <h4>肖像与声音使用</h4>
      {options?.roles == null ? <p role="status">角色列表暂不可用，已有授权记录保留。</p>
        : options.roles.length === 0 && <p role="status">暂无已配置角色，已有授权记录保留。</p>}
      {roles.map(id => {
        const role = options?.roles?.find(row => row.id === id), saved = draft.roleRights.find(row => row.roleId === id)
        const currentRevision = role && saved?.roleRevision === role.roleRevision
        return <fieldset key={id}><legend>{role?.name ?? id + '（当前不可用）'}</legend>
          {saved && !currentRevision && <p>原授权对应的角色素材已变化或未确认，请重新核对。</p>}
          {(['face', 'voice'] as const).map(kind => <label key={kind}><input type="checkbox" name={'role-' + id + '-' + kind} checked={saved?.[kind] === true && (!role || currentRevision === true)}
            disabled={!role} onChange={event => change({ roleRights: [...draft.roleRights.filter(row => row.roleId !== id), {
              roleId: id, roleRevision: role!.roleRevision, face: currentRevision ? saved!.face : false, voice: currentRevision ? saved!.voice : false,
              [kind]: event.target.checked,
            }] })} />{kind === 'face' ? '我有权使用此角色的肖像' : '我有权使用此角色的声音'}</label>)}
        </fieldset>
      })}
      <label><input type="checkbox" name="aiDisclosure" checked={draft.aiDisclosureAcknowledged}
        onChange={event => change({ aiDisclosureAcknowledged: event.target.checked })} />我已了解生成内容需按平台要求标识 AI 内容</label>
    </fieldset>
    <div className={css.toolbar}>
      <button type="button" disabled={busy || uncertain || !dirty || !valid || !props.saveTaskDefaults} onClick={() => write(false)}>保存设置</button>
      <button type="button" disabled={busy || uncertain || !props.revokeTaskDefaults} onClick={() => write(true)}>撤销默认授权</button>
      <button type="button" disabled={busy || !props.readTaskDefaults} onClick={() => read()}>重新读取已保存设置</button>
      <button type="button" disabled={busy || dirty || uncertain || !props.readTaskDefaults} onClick={() => read(true)}>检查已保存目录与环境</button>
    </div>
    {dirty && <p role="status">有未保存的修改。</p>}
    {!valid && <p role="alert">预算请填写非负金额，最多六位小数。</p>}
    {message && <p role={uncertain ? 'alert' : 'status'}>{message}</p>}
    {readiness !== undefined && <MediaReadinessDetails value={readiness} />}
  </details>
}

