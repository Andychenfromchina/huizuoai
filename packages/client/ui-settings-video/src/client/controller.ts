/** Identity-bound UI projection of the single Host video settings service. */
import { randomUUID } from '@deepseek-ai/dsh-util-crypto'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { Change, Clip, Content, CoverStyle, Draft, Preview, FontInfo, PlatformInfo, ResponseIdentity, SampleAvailability, SampleInfo, Source, Style, StylePatch, Styles, Target, TaskRef, VideoSettingsError, VideoSettingsRequest, VideoSettingsResponse } from '@deepseek-ai/dsh-video-settings/types'
import type { SubtitleRatioWorkspace } from './SubtitleRatios.tsx'
import { SUBTITLE_RATIOS } from './SubtitleRatios.tsx'
import type { GenerationPlan, PlanInspection } from '@deepseek-ai/dsh-video-settings/types'

/** Host operations used by UI and AI resolve through the same generated Remote. */
export type VideoSettingsCall = (request: VideoSettingsRequest, signal?: AbortSignal) => Promise<VideoSettingsResponse>

/** UI projection; the Host remains authoritative for every draft and saved style. */
export interface VideoSettingsView {
  metadataRead?: { state: 'loading' | 'slow' | 'error'; stage: string } | undefined
  pageTraceId?: string | undefined
  identity?: ResponseIdentity | undefined
  styles?: Styles | undefined
  fontStatus: 'unknown' | 'loading' | 'ready' | 'error'
  resourceStatus: 'unknown' | 'loading' | 'ready' | 'error'
  fonts: readonly FontInfo[]
  platforms: readonly PlatformInfo[]
  samples: readonly SampleInfo[]
  sampleAvailability?: SampleAvailability | undefined
  limits: Readonly<Record<string, number>>
  draft?: Draft | undefined
  /** Exact draft acknowledged by a successful defaults save in this member lifetime. */
  savedDraft?: Pick<Draft, 'draftId' | 'version'> | undefined
  currentTask: TaskRef | null
  busy: boolean
  writeUncertain: boolean
  previewing: boolean
  adjacentPreview?: Preview | undefined
  /** Optional projection from the adjacent draft, never inferred from the selected draft's dirty flag. */
  adjacentPreviewStale?: boolean | undefined
  adjacentBusy: boolean
  adjacentFailed: boolean
  externalPreview: boolean
  changes: readonly Change[]
  error?: VideoSettingsError | undefined
  conflict?: Styles | undefined
  content: Content
  source?: Source | undefined
  clip?: Clip | undefined
  inputVersion: number
  /** Changes only after the Host accepts a reset, never when it is merely requested. */
  resetVersion: number
  previewInputVersion?: number | undefined
  planInspection?: PlanInspection | undefined
  inspectionVersion?: number | undefined
  inspecting?: boolean | undefined
}

/**
 * Use only this member's catalogued still images for a global cover preview.
 * @param source - Media source chosen for this preview.
 * @param samples - Samples in the current member's catalog.
 * @returns ID of the selected image sample or the default cover sample.
 */
export function coverSampleId(source: Source | undefined, samples: readonly SampleInfo[]): string {
  return source && 'sampleId' in source && samples.some(sample => sample.kind === 'image' && sample.sampleId === source.sampleId)
    ? source.sampleId : 'classic-cover-sample'
}

/** Maximum number of Unicode code points in the cover subtitle. */
export const COVER_SUBTITLE_LIMIT = 10

/**
 * Count Unicode code points, including whitespace and punctuation, as the renderer does.
 * @param content - Preview content containing the optional cover subtitle.
 * @returns Number of Unicode code points in the cover subtitle.
 */
export function coverSubtitleLength(content: Content): number {
  return Array.from(content.subtitle ?? '').length
}

/** Preview text is separate from saved styles and existing work content. */
const defaultContent = (target?: Target): Content => {
  const content: Content = { title: '会说更会工作的智能员工', subtitleText: '会说更会工作的智能员工' }
  if (target?.kind === 'cover' && ['douyin', 'wechat_channels', 'kuaishou'].includes(target.platform)) {
    content.title = '全自动工作'
    content.subtitle = '会说更会工作的员工'
  }
  return content
}

const initial = (): VideoSettingsView => ({ fontStatus:'unknown',resourceStatus:'unknown',fonts: [], platforms: [], samples: [], limits: {}, currentTask: null, busy: false, writeUncertain: false,
  previewing: false, adjacentBusy: false, adjacentFailed: false, externalPreview: false,
  changes: [], content: defaultContent(), inputVersion: 0, resetVersion: 0,
})
const targetKey = (target: Target): string => JSON.stringify(target, Object.keys(target).sort())
/**
 * Global pages may reuse unbound legacy preview drafts, never a task's draft.
 * @param draft - Draft selected in the settings view.
 * @returns Whether the selected draft edits global defaults.
 */
export const isGlobalDefaultDraft = (draft: Draft | undefined): draft is Draft => draft !== undefined
  && draft.target.kind !== 'generation' && draft.task === null && draft.scope !== 'task'
function responseDraft(result: VideoSettingsResponse): Draft | undefined {
  return 'draft' in result ? result.draft : undefined
}
const draftKey = (target: Target, defaults = false): string => defaults ? `defaults:${targetKey(target)}` : targetKey(target)

/**
 * Keeps async responses tied to the member, selected object and current preview input.
 * No retry here can duplicate a save or render; callers explicitly retry after readback.
 */
export class VideoSettingsController {
  /** Observable settings view with the current draft, resources, and operation state. */
  readonly state = createSnapshotStore<VideoSettingsView>(initial())
  private generation = 0
  private readSequence = 0
  private readController: AbortController | undefined
  private refreshRead: { key: string; promise: Promise<void> } | undefined
  private metadataSelection = false
  private readonly resourceReads = new Map<string,{ controller:AbortController;promise:Promise<boolean> }>()
  private previewSequence = 0
  private previewController: AbortController | undefined
  private inspectionSequence = 0
  private readonly drafts = new Map<string, Draft>()
  private contextSessionId: string | undefined
  private contextQueue: Promise<void> = Promise.resolve()
  private mutation: Promise<void> | undefined
  private uncertainDraftId: string | undefined

  /** @param call - generated, identity-guarded Host operation. */
  constructor(private readonly call: VideoSettingsCall) {}

  /** Clear all projections on logout, member replacement or plugin disposal. */
  invalidate(): void {
    this.cancelReads()
    this.generation++
    this.readSequence++
    this.previewSequence++
    this.inspectionSequence++
    this.drafts.clear()
    this.contextSessionId = undefined
    this.mutation = undefined
    this.uncertainDraftId = undefined
    this.state.set(initial())
  }

  /** Drop pending page reads and inspections when their settings page closes. */
  cancelReads(): void {
    this.cancelMetadataRead()
    this.cancelPreview()
    for(const read of this.resourceReads.values())read.controller.abort()
    this.resourceReads.clear()
    this.readSequence++
    this.inspectionSequence++
    this.state.set({ ...this.state.getSnapshot(), inspecting: false, previewing: false, adjacentBusy: false,
      ...(this.state.getSnapshot().fontStatus==='loading'?{ fontStatus:'unknown' as const }:{}),
      ...(this.state.getSnapshot().resourceStatus==='loading'?{ resourceStatus:'unknown' as const }:{}) })
  }

  private cancelPreview(): void {
    this.previewSequence++
    this.previewController?.abort()
    this.previewController = undefined
  }

  private cancelMetadataRead(): void {
    this.readController?.abort(); this.readController = undefined
    this.refreshRead = undefined
    this.readSequence++
    this.state.set({ ...this.state.getSnapshot(), metadataRead: undefined,
      ...(this.metadataSelection ? { busy: false } : {}) })
    this.metadataSelection = false
  }

  /** Only metadata waits are bounded. Abort propagates even when a transport never settles. */
  private async readMetadata(
    run: (signal: AbortSignal) => Promise<VideoSettingsResponse>,
    controller: AbortController,
    stage: string,
  ): Promise<VideoSettingsResponse> {
    this.state.set({ ...this.state.getSnapshot(), metadataRead: { state: 'loading', stage },
      ...(this.state.getSnapshot().error?.code === 'READ_FAILED' ? { error: undefined } : {}) })
    let stop!: () => void
    const cancelled = new Promise<never>((_, reject) => {
      stop = () => {
        const reason: unknown = controller.signal.reason
        reject(reason instanceof Error ? reason : new Error(stage + '_ABORTED', { cause: reason }))
      }
      if (controller.signal.aborted) stop()
      else controller.signal.addEventListener('abort', stop, { once: true })
    })
    const slow = setTimeout(() => {
      if (this.readController === controller && !controller.signal.aborted)
        this.state.set({ ...this.state.getSnapshot(), metadataRead: { state: 'slow', stage } })
    }, 2000)
    const deadline = setTimeout(() => {
      controller.abort(new Error(stage + '_TIMEOUT'))
    }, 5000)
    try { return await Promise.race([run(controller.signal), cancelled]) }
    finally {
      clearTimeout(slow); clearTimeout(deadline)
      controller.signal.removeEventListener('abort', stop)
    }
  }

  /**
   * Same-key reads share one request. Closing the page cancels its pending metadata only.
   * @param sessionId - Identity of the source conversation.
   * @param followConversation - Whether to follow the active conversation's settings context.
   * @param defaultsOnly - Whether to read member defaults independently of task settings.
   */
  refresh(sessionId?: string, followConversation = false, defaultsOnly = false): Promise<void> {
    const selected = this.state.getSnapshot().draft
    const key = JSON.stringify([this.generation, sessionId, followConversation, defaultsOnly, selected?.draftId, selected?.version])
    if (this.refreshRead?.key === key) return this.refreshRead.promise
    this.cancelMetadataRead()
    const promise = this.refreshMetadata(sessionId, followConversation, defaultsOnly)
    this.refreshRead = { key, promise }
    void promise.finally(() => { if (this.refreshRead?.promise === promise) this.refreshRead = undefined })
    return promise
  }

  private async refreshMetadata(sessionId?: string, followConversation = false, defaultsOnly = false): Promise<void> {
    const generation = this.generation, sequence = ++this.readSequence
    const readController = new AbortController(); this.readController = readController
    const pageTraceId = randomUUID()
    this.state.set({ ...this.state.getSnapshot(), pageTraceId })
    try {
      const result = await this.readMetadata(async (signal) => {
        // End this read's wait after 5s without cancelling or retrying a pending write.
        if (this.mutation !== undefined) await this.waitForMutations()
        signal.throwIfAborted()
        const selected = this.state.getSnapshot().draft
        const draftId = followConversation || defaultsOnly && !isGlobalDefaultDraft(selected) ? undefined : selected?.draftId
        return this.call({ action: 'read', projection: 'metadata', traceId: pageTraceId,
          ...(draftId === undefined ? {} : { draftId }), ...(defaultsOnly || sessionId === undefined ? {} : { sessionId }) }, signal)
      }, readController, 'SETTINGS_METADATA')
      if (generation !== this.generation || sequence !== this.readSequence) return
      if (!result.ok) { this.fail(result.error); return }
      if (result.action !== 'read') throw new Error('Unexpected video settings response')
      if (defaultsOnly && result.draft !== undefined && !isGlobalDefaultDraft(result.draft)) throw new Error('DEFAULT_DRAFT_REQUIRED')
      const previous = this.state.getSnapshot()
      if (previous.identity !== undefined && previous.identity.ownerEpoch !== result.ownerEpoch) this.invalidate()
      const replaced = result.draft !== undefined && (previous.draft?.draftId !== result.draft.draftId
        || previous.identity?.ownerEpoch !== result.ownerEpoch)
      const previewChanged = previous.draft?.preview?.previewId !== result.draft?.preview?.previewId
      if (result.draft !== undefined) this.rememberDraft(result.draft)
      this.state.set({ ...this.state.getSnapshot(), ...(replaced ? {
        content: defaultContent(result.draft?.target),
        source: undefined,
        clip: undefined,
      } : {}),
      ...(replaced || previewChanged ? {
        externalPreview: result.draft?.preview != null,
        previewInputVersion: undefined,
        adjacentPreview: undefined,
      } : {}),
      identity: { ownerKey: result.ownerKey, ownerEpoch: result.ownerEpoch, defaultsRevision: result.defaultsRevision },
      styles: result.styles,
      platforms: result.platforms, currentTask: defaultsOnly ? null : result.currentTask,
      ...(result.draft === undefined
        ? defaultsOnly && !isGlobalDefaultDraft(previous.draft) ? { draft: undefined } : {}
        : { draft: result.draft }), error: undefined,
      writeUncertain: this.state.getSnapshot().writeUncertain && this.uncertainDraftId !== undefined
        && result.draft?.draftId !== this.uncertainDraftId })
      // A refresh is strictly read-only; explicit selection retains context binding below.
    } catch (_error: unknown) {
      if (generation === this.generation && sequence === this.readSequence)
        this.state.set({ ...this.state.getSnapshot(), metadataRead: { state: 'error', stage: 'SETTINGS_METADATA' },
          ...(this.state.getSnapshot().busy ? {} : { error: { code: 'READ_FAILED', message: '', retryable: true } }) })
    } finally {
      if (this.readController === readController) {
        this.readController = undefined
        if (this.state.getSnapshot().metadataRead?.state !== 'error')
          this.state.set({ ...this.state.getSnapshot(), metadataRead: undefined })
      }
    }
  }

  /**
   * Resource reads never replace the selected draft or its local edits.
   * @param projection - Resource group to load for the settings view.
   * @returns Whether the requested resource projection was successfully loaded.
   */
  loadResources(projection:'fonts'|'capabilities'='fonts'):Promise<boolean>{
    const pending=this.resourceReads.get(projection);if(pending)return pending.promise
    const identity=this.state.getSnapshot().identity
    if(!identity)return Promise.resolve(false)
    const generation=this.generation,controller=new AbortController(),field=projection==='fonts'?'fontStatus':'resourceStatus'
    this.state.set({ ...this.state.getSnapshot(),[field]:'loading' })
    const promise=(async()=>{
      try{
        const result=await this.call({ action:'read',projection },controller.signal)
        controller.signal.throwIfAborted()
        const current=this.state.getSnapshot()
        if(generation!==this.generation||current.identity?.ownerEpoch!==identity.ownerEpoch)return false
        if(!result.ok||result.action!=='read'||result.ownerKey!==identity.ownerKey||result.ownerEpoch!==identity.ownerEpoch)throw new Error('RESOURCE_READ_FAILED')
        this.state.set({ ...current,fontStatus:'ready',fonts:result.fonts,limits:result.limits,
          ...(projection==='capabilities'?{ resourceStatus:'ready' as const,samples:result.samples,sampleAvailability:result.sampleAvailability }:{}) })
        return true
      }catch{
        if(!controller.signal.aborted&&generation===this.generation)this.state.set({ ...this.state.getSnapshot(),[field]:'error' })
        return false
      }finally{
        if(this.resourceReads.get(projection)?.controller===controller)this.resourceReads.delete(projection)
      }
    })()
    this.resourceReads.set(projection,{ controller,promise });return promise
  }

  /**
   * Select a retained draft in its global or task namespace, or create exactly one draft.
   * @param target - Settings target whose draft or style is requested.
   * @param contextSessionId - Conversation to bind when selecting the target.
   * @param defaultsOnly - Whether to read member defaults independently of task settings.
   */
  select(target: Target, contextSessionId?: string, defaultsOnly = false): Promise<void> {
    return this.execute(() => {
      const current = this.state.getSnapshot()
      if (current.identity === undefined) return
      const known = this.drafts.get(draftKey(target, defaultsOnly || contextSessionId === undefined && target.kind !== 'generation'))
      const request: VideoSettingsRequest = known === undefined
        ? { action: 'openDraft', ownerEpoch: current.identity.ownerEpoch, target,
          ...(defaultsOnly ? { scope: 'defaults' } : contextSessionId === undefined ? {} : { contextSessionId }) }
        : { action: 'read', projection:'metadata', draftId: known.draftId, ...(defaultsOnly || contextSessionId === undefined ? {} : { sessionId: contextSessionId }) }
      return request
    }, true, undefined, defaultsOnly, target)
  }

  private rememberDraft(draft: Draft): void {
    this.drafts.set(draftKey(draft.target, isGlobalDefaultDraft(draft)), draft)
  }

  /**
   * Project each ratio from its own retained Host draft or the matching saved default.
   * @returns The current draft styles indexed by ratio, when available.
   */
  subtitleStyles(): SubtitleRatioWorkspace['drafts'] | undefined {
    const { styles } = this.state.getSnapshot()
    if (styles === undefined || styles.subtitleRatios === undefined) return
    const values = {} as SubtitleRatioWorkspace['drafts']
    for (const ratio of SUBTITLE_RATIOS) {
      const retained = this.drafts.get(draftKey({ kind: 'subtitle', ratio }, true))
      const style = retained?.style ?? (ratio === '9:16' ? styles.subtitle : styles.subtitleRatios[ratio])
      if (style === undefined || !('referenceCanvas' in style)) return
      values[ratio] = { style, dirty: retained?.dirty ?? false }
    }
    return values
  }

  /**
   * Each cover schematic uses that target's retained draft, then its saved style.
   * @param target - Settings target whose draft or style is requested.
   * @returns Cover style for the requested target, when available.
   */
  coverStyle(target: Extract<Target, { kind: 'cover' }>): CoverStyle | undefined {
    const current = this.state.getSnapshot()
    const retained = this.drafts.get(draftKey(target, true))
    const style = current.draft?.target.kind === 'cover' && targetKey(current.draft.target) === targetKey(target)
      ? current.draft.style : retained?.style ?? current.styles?.covers[target.platform]?.[target.orientation]
    return style !== undefined && 'canvas' in style ? style : undefined
  }

  /**
   * Include queued writes before their busy state reaches React.
   * @returns Whether a settings operation is still pending.
   */
  hasPendingOperation(): boolean {
    const state = this.state.getSnapshot()
    return this.mutation !== undefined || state.busy || state.writeUncertain
  }

  /**
   * Check whether this controller has draft changes awaiting a save.
   * @returns Whether a draft has unsaved changes.
   */
  hasUnsavedDrafts(): boolean {
    return this.state.getSnapshot().draft?.dirty === true || [...this.drafts.values()].some(
      draft => isGlobalDefaultDraft(draft) && draft.dirty,
    )
  }

  /**
   * Open an existing affected plan by its Host-owned id without creating a draft.
   * @param draftId - Saved generation draft to select.
   */
  selectGenerationDraft(draftId: string): Promise<void> {
    return this.execute(() => this.state.getSnapshot().identity === undefined ? undefined : { action: 'read', projection: 'metadata', draftId }, true, 'generation')
  }

  /**
   * Apply the requested style changes to the current draft.
   * @param patch - one field or nested subset, merged by the Host.
   */
  patch(patch: StylePatch | ((style: Style) => StylePatch)): Promise<void> {
    return this.execute(() => {
      const { identity, draft } = this.state.getSnapshot()
      if (identity === undefined || draft === undefined) return
      return { action: 'patchDraft', ownerEpoch: identity.ownerEpoch, ref: { draftId: draft.draftId, version: draft.version }, patch: typeof patch === 'function' ? patch(draft.style) : patch }
    })
  }

  /** Restore only the selected draft, without changing any saved defaults. */
  reset(): Promise<void> {
    return this.execute(() => {
      const { identity, draft } = this.state.getSnapshot()
      if (identity === undefined || draft === undefined) return
      return { action: 'resetDraft', ownerEpoch: identity.ownerEpoch, ref: { draftId: draft.draftId, version: draft.version } }
    })
  }

  /**
   * Copy settings from the selected style to the requested destination.
   * @param targets - exact destinations chosen by the user, never inferred platforms.
   */
  copy(targets: Target[]): Promise<void> {
    return this.execute(() => {
      const { identity, draft } = this.state.getSnapshot()
      if (identity === undefined || draft === undefined || targets.length === 0) return
      return { action: 'copyStyle', ownerEpoch: identity.ownerEpoch, ref: { draftId: draft.draftId, version: draft.version }, targets }
    })
  }

  /**
   * Update the content used for the current preview.
   * @param content - sample text only; never part of a defaults write.
   */
  setContent(content: Content): void {
    const current = this.state.getSnapshot()
    this.cancelPreview()
    this.state.set(
      { ...current, content, externalPreview: false, inputVersion: current.inputVersion + 1,
        previewing: false, adjacentPreview: undefined, adjacentBusy: false, adjacentFailed: false },
    )
  }

  /**
   * Select the media source to use in the preview.
   * @param source - Host-bound selected media or a catalogued sample.
   */
  setSource(source: Source): void {
    const current = this.state.getSnapshot()
    this.cancelPreview()
    this.state.set(
      { ...current, source, externalPreview: false, inputVersion: current.inputVersion + 1,
        previewing: false, adjacentPreview: undefined, adjacentBusy: false, adjacentFailed: false },
    )
  }

  /**
   * A preview-only selection invalidates old media without changing defaults.
   * @param clip - Start and end of the preview interval.
   */
  setClip(clip: Clip | undefined): void {
    const current = this.state.getSnapshot()
    this.cancelPreview()
    this.state.set({ ...current, clip, inputVersion: current.inputVersion + 1, previewing: false, externalPreview: false })
  }

  /** Preview is independently sequenced even when the draft version has not changed. */
  async preview(): Promise<void> {
    const entered = this.generation, enteredSequence = this.previewSequence
    const enteredDraftId = this.state.getSnapshot().draft?.draftId
    if (this.mutation !== undefined) await this.waitForMutations()
    if (entered !== this.generation || enteredSequence !== this.previewSequence) return
    const current = this.state.getSnapshot()
    if (current.identity === undefined || current.draft === undefined || current.busy || current.previewing
      || current.draft.draftId !== enteredDraftId) return
    if (current.draft.target.kind === 'cover' && coverSubtitleLength(current.content) > COVER_SUBTITLE_LIMIT) return
    this.cancelPreview()
    const controller = new AbortController(); this.previewController = controller
    const generation = this.generation, sequence = this.previewSequence
    const draft = current.draft
    this.readSequence++
    this.state.set({ ...current, previewing: true, adjacentBusy: false, error: undefined })
    try {
      const result = await this.call({ action: 'preview', ownerEpoch: current.identity.ownerEpoch,
        ref: { draftId: draft.draftId, version: draft.version }, content: current.content,
        ...(current.source === undefined ? {} : { source: current.source }),
        ...(current.clip === undefined ? {} : { clip: current.clip }) }, controller.signal)
      const latest = this.state.getSnapshot()
      if (generation !== this.generation || sequence !== this.previewSequence
        || latest.draft?.draftId !== draft.draftId || latest.draft.version !== draft.version
        || latest.inputVersion !== current.inputVersion) return
      if (!result.ok) { this.fail(result.error); return }
      if (result.action !== 'preview' || result.ownerEpoch !== current.identity.ownerEpoch) throw new Error('Unexpected preview response')
      this.state.set({ ...latest, identity: {
        ownerKey: result.ownerKey,
        ownerEpoch: result.ownerEpoch,
        defaultsRevision: result.defaultsRevision,
      }, draft: result.draft, previewing: false,
      previewInputVersion: current.inputVersion, externalPreview: false, error: undefined })
      if (this.contextSessionId !== undefined) await this.bindContext(this.contextSessionId, false, true)
      if (draft.target.kind === 'cover') await this.previewAdjacent(current, generation, sequence, controller.signal)
    } catch (_error: unknown) {
      if (generation === this.generation && sequence === this.previewSequence) this.fail({ code: 'RENDER_FAILED', message: '', retryable: true })
    } finally {
      if (this.previewController === controller) this.previewController = undefined
    }
  }

  private async previewAdjacent(input: VideoSettingsView, generation: number, sequence: number, signal: AbortSignal): Promise<void> {
    const target = input.draft?.target, identity = input.identity
    if (target?.kind !== 'cover' || identity === undefined || signal.aborted) return
    const adjacent: Target = { ...target, orientation: target.orientation === 'vertical' ? 'horizontal' : 'vertical' }
    const current = (): boolean => generation === this.generation && sequence === this.previewSequence
    this.state.set({ ...this.state.getSnapshot(), adjacentBusy: true, adjacentFailed: false })
    try {
      const defaults = isGlobalDefaultDraft(input.draft)
      const known = this.drafts.get(draftKey(adjacent, defaults))
      const selected = await this.call(known === undefined
        ? { action: 'openDraft', ownerEpoch: identity.ownerEpoch, target: adjacent, ...(defaults ? { scope: 'defaults' } : {}) }
        : { action: 'read', projection:'metadata', draftId: known.draftId }, signal)
      if (!current()) return
      const draft = selected.ok && selected.ownerEpoch === identity.ownerEpoch ? responseDraft(selected) : undefined
      if (draft === undefined) throw new Error('ADJACENT_DRAFT_UNAVAILABLE')
      this.rememberDraft(draft)
      const rendered = await this.call({ action: 'preview', ownerEpoch: identity.ownerEpoch,
        ref: { draftId: draft.draftId, version: draft.version }, content: input.content,
        ...(input.source === undefined ? {} : { source: input.source }) }, signal)
      if (!current()) return
      if (!rendered.ok || rendered.action !== 'preview' || rendered.ownerEpoch !== identity.ownerEpoch) throw new Error('ADJACENT_PREVIEW_UNAVAILABLE')
      this.state.set({ ...this.state.getSnapshot(), adjacentPreview: rendered.preview, adjacentBusy: false })
    } catch (_error: unknown) {
      if (current()) this.state.set({ ...this.state.getSnapshot(), adjacentBusy: false, adjacentFailed: true })
    }
  }

  /** Save only the selected draft against its original defaults revision. */
  saveDefault(): Promise<void> {
    return this.execute(() => {
      const { identity, draft } = this.state.getSnapshot()
      if (identity === undefined || draft === undefined) return
      // Work-specific music must never be promoted to reusable member defaults.
      if (draft.target.kind === 'editing' && 'pace' in draft.style && draft.style.audio.music.mode !== 'none') {
        this.fail({ code: 'INVALID_STYLE', message: 'WORK_MUSIC_NOT_GLOBAL_DEFAULT', retryable: false }); return
      }
      return { action: 'saveDefault', ownerEpoch: identity.ownerEpoch, ref: { draftId: draft.draftId, version: draft.version },
        expectedRevision: draft.baseRevision }
    })
  }

  /** Apply the exact queued draft to the existing task, without creating work. */
  applyTask(): Promise<void> {
    return this.execute(() => {
      const { identity, draft, currentTask } = this.state.getSnapshot()
      if (identity === undefined || draft === undefined || currentTask === null) return
      return { action: 'applyTask', ownerEpoch: identity.ownerEpoch,
        ref: { draftId: draft.draftId, version: draft.version }, task: currentTask }
    })
  }

  /**
   * Array edits use the latest accepted plan so queued shot changes cannot overwrite siblings.
   * @param change - Changes to apply to the selected generation plan.
   */
  updatePlan(change: (plan: GenerationPlan) => Partial<GenerationPlan>): Promise<void> {
    return this.execute(() => {
      const { identity, draft } = this.state.getSnapshot()
      if (identity === undefined || draft?.target.kind !== 'generation' || !('shots' in draft.style)) return
      return { action: 'patchDraft', ownerEpoch: identity.ownerEpoch, ref: { draftId: draft.draftId, version: draft.version }, patch: change(draft.style) }
    })
  }

  /** Inspect the latest granted plan without submitting generation or using a key. */
  async inspectPlan(): Promise<void> {
    const entered = this.generation
    if (this.mutation !== undefined) await this.waitForMutations()
    if (entered !== this.generation) return
    const { identity, draft } = this.state.getSnapshot()
    if (identity === undefined || draft?.target.kind !== 'generation') return
    const sequence = ++this.inspectionSequence
    this.state.set({ ...this.state.getSnapshot(), inspecting: true, planInspection: undefined })
    try {
      const result = await this.call({ action: 'inspectPlan', ownerEpoch: identity.ownerEpoch,
        ref: { draftId: draft.draftId, version: draft.version },
        ...(this.contextSessionId === undefined ? {} : { sessionId: this.contextSessionId }) })
      const current = this.state.getSnapshot()
      if (entered !== this.generation || sequence !== this.inspectionSequence ||
        current.draft?.draftId !== draft.draftId || current.draft.version !== draft.version) return
      if (!result.ok) { this.state.set({ ...current, inspecting: false, error: result.error }); return }
      if (result.action !== 'inspectPlan' || result.ownerEpoch !== identity.ownerEpoch ||
        result.draft.draftId !== draft.draftId || result.draft.version !== draft.version) throw new Error('PLAN_CHANGED')
      this.state.set({ ...current, inspecting: false, planInspection: result, inspectionVersion: draft.version, error: undefined })
    } catch (_error: unknown) {
      if (entered === this.generation && sequence === this.inspectionSequence)
        this.state.set({ ...this.state.getSnapshot(), inspecting: false, error: { code: 'READ_FAILED', message: '', retryable: true } })
    }
  }

  /**
   * Explicit open/close stay ordered; automatic sync must still own the binding at dequeue.
   * @param sessionId - Identity of the source conversation.
   * @param clear - Whether to clear the currently bound editing context.
   * @param automatic - Whether the controller initiated this binding during a refresh.
   * @returns Whether the requested conversation context was bound.
   */
  async bindContext(sessionId: string, clear = false, automatic = false): Promise<boolean> {
    const generation = this.generation
    const result = this.contextQueue.then(() => generation === this.generation
      && (!automatic || this.contextSessionId === sessionId) ? this.bindContextNow(sessionId, clear) : false)
    this.contextQueue = result.then(() => {})
    return result
  }

  private async bindContextNow(sessionId: string, clear: boolean): Promise<boolean> {
    const { identity, draft } = this.state.getSnapshot()
    if (identity === undefined || (!clear && draft === undefined)) return false
    const generation = this.generation
    try {
      const result = await this.call({ action: 'bindContext', ownerEpoch: identity.ownerEpoch, sessionId,
        ref: clear || draft === undefined ? null : { draftId: draft.draftId, version: draft.version } })
      if (generation !== this.generation) return false
      if (!result.ok) { this.fail(result.error); return false }
      if (result.action !== 'bindContext' || result.ownerEpoch !== identity.ownerEpoch) throw new Error('CONTEXT_BIND_FAILED')
      this.contextSessionId = clear ? undefined : sessionId
      return true
    } catch (_error: unknown) {
      if (generation === this.generation) this.fail({ code: 'CONTEXT_BIND_FAILED', message: '', retryable: true })
      return false
    }
  }

  private fail(error: VideoSettingsError): void {
    if (error.code === 'MEMBER_CHANGED') this.invalidate()
    this.state.set({ ...this.state.getSnapshot(), busy: false, previewing: false, adjacentBusy: false, error, writeUncertain: this.state.getSnapshot().writeUncertain || error.code === 'WRITE_UNCERTAIN' })
  }

  /** Keep accepted writes in order; construct each request with the last accepted version. */
  private execute(createRequest: () => VideoSettingsRequest | undefined, selection = false, expectedKind?: Target['kind'], defaultsOnly = false, expectedTarget?: Target): Promise<void> {
    this.cancelMetadataRead()
    const generation = this.generation
    const selected = this.state.getSnapshot().draft
    const operation = (this.mutation ?? Promise.resolve()).then(async () => {
      if (generation !== this.generation) return
      // A queued edit belongs to the draft visible when it was accepted, including its ratio.
      if (!selection && selected !== undefined && selected.draftId !== this.state.getSnapshot().draft?.draftId) {
        this.fail({ code: 'INVALID_REQUEST', message: '', retryable: false }); return
      }
      const request = createRequest()
      if (request !== undefined) {
        if (this.state.getSnapshot().writeUncertain && request.action !== 'read') return
        await this.executeNow(request, selection, expectedKind, defaultsOnly, expectedTarget)
      }
    })
    this.mutation = operation
    return operation.finally(() => {
      if (this.mutation === operation) this.mutation = undefined
    })
  }

  /** Reads and previews wait through any writes accepted while an earlier write was pending. */
  private async waitForMutations(): Promise<void> {
    while (this.mutation !== undefined) {
      const pending = this.mutation
      await pending
      if (this.mutation === pending) return
    }
  }

  private async executeNow(request: VideoSettingsRequest, selection: boolean, expectedKind?: Target['kind'], defaultsOnly = false, expectedTarget?: Target): Promise<void> {
    const current = this.state.getSnapshot()
    const generation = this.generation
    this.cancelMetadataRead()
    const sequence = this.readSequence
    const readController = request.action === 'read' ? new AbortController() : undefined
    if (readController) { this.readController = readController; this.metadataSelection = true }
    this.cancelPreview()
    this.inspectionSequence++
    this.state.set({ ...current, metadataRead: undefined, busy: true, previewing: false, adjacentBusy: false, error: undefined,
      planInspection: undefined, inspectionVersion: undefined, inspecting: false })
    try {
      const result = readController
        ? await this.readMetadata(signal => this.call(request, signal), readController, 'DRAFT_METADATA')
        : await this.call(request)
      if (generation !== this.generation || readController && sequence !== this.readSequence) return
      if (!result.ok) {
        if (result.error.code === 'WRITE_UNCERTAIN') this.uncertainDraftId = 'ref' in request && request.ref !== null ? request.ref.draftId : undefined
        this.fail(result.error)
        if (generation === this.generation && result.current !== undefined) this.state.set(
          { ...this.state.getSnapshot(), conflict: result.current },
        )
        return
      }
      if (result.action !== request.action || result.action==='readIdentity') throw new Error('Unexpected video settings response')
      if (defaultsOnly && (!('draft' in result) || !isGlobalDefaultDraft(result.draft))) throw new Error('DRAFT_SELECTION_MISMATCH')
      const draft = responseDraft(result)
      if (expectedTarget !== undefined && (draft === undefined || targetKey(draft.target) !== targetKey(expectedTarget)
        || request.action === 'read' && draft.draftId !== request.draftId)) throw new Error('DRAFT_SELECTION_MISMATCH')
      if (expectedKind !== undefined && (draft?.target.kind !== expectedKind
        || request.action !== 'read' || draft.draftId !== request.draftId)) throw new Error('DRAFT_SELECTION_MISMATCH')
      if (current.identity !== undefined && result.ownerEpoch !== current.identity.ownerEpoch) {
        this.fail({ code: 'MEMBER_CHANGED', message: '', retryable: false }); return
      }
      const next = {
        ...this.state.getSnapshot(),
        identity: { ownerKey: result.ownerKey, ownerEpoch: result.ownerEpoch, defaultsRevision: result.defaultsRevision },
        busy: false,
        error: undefined,
      }
      if (draft !== undefined) {
        next.draft = draft
        this.rememberDraft(draft)
      }
      if ('styles' in result) next.styles = result.styles
      if (request.action === 'read' && 'draft' in result && draft?.draftId === this.uncertainDraftId) next.writeUncertain = false
      if (result.action === 'saveDefault') {
        next.conflict = undefined
        if (request.action === 'saveDefault' && result.draft.draftId === request.ref.draftId
          && result.draft.version >= request.ref.version && !result.draft.dirty)
          next.savedDraft = { draftId: result.draft.draftId, version: result.draft.version }
      }
      if ('changes' in result) next.changes = result.changes
      if (result.action === 'copyStyle') for (const draft of result.drafts) {
        this.rememberDraft(draft)
        // Copy creates a new draft id, so invalidate by the affected cover target, not id/version.
        const adjacent = next.adjacentPreview?.target
        if (draft.target.kind === 'cover' && adjacent?.kind === 'cover'
          && draft.target.platform === adjacent.platform && draft.target.orientation === adjacent.orientation) {
          next.adjacentPreview = undefined; next.adjacentPreviewStale = undefined; next.adjacentFailed = false
        }
      }
      if (result.action === 'resetDraft') {
        next.resetVersion++
        next.content = defaultContent(result.draft.target); next.inputVersion++; next.externalPreview = false
        next.adjacentPreview = undefined; next.previewInputVersion = undefined
      }
      if (selection) {
        next.content = defaultContent(next.draft?.target); next.externalPreview = next.draft?.preview != null
        next.source = isGlobalDefaultDraft(current.draft) && current.draft.target.kind === 'cover'
          && isGlobalDefaultDraft(next.draft) && next.draft.target.kind === 'cover'
          ? { sampleId: coverSampleId(current.source, current.samples) } : undefined
        delete next.clip; next.inputVersion++
        delete next.previewInputVersion
        next.changes = []
        next.conflict = undefined
        next.adjacentPreview = undefined
        next.adjacentBusy = false
      }
      this.state.set(next)
      if (this.contextSessionId !== undefined) await this.bindContext(this.contextSessionId, false, true)
    } catch (_error: unknown) {
      if (generation === this.generation && (!readController || sequence === this.readSequence)) {
        if (readController) this.state.set({ ...this.state.getSnapshot(), metadataRead: { state: 'error', stage: 'DRAFT_METADATA' } })
        if (request.action !== 'read') this.uncertainDraftId = 'ref' in request && request.ref !== null ? request.ref.draftId : undefined
        this.fail({ code: request.action === 'read' ? 'READ_FAILED' : 'WRITE_UNCERTAIN', message: '', retryable: true })
      }
    } finally {
      if (readController && this.readController === readController) {
        this.readController = undefined; this.metadataSelection = false
        if (this.state.getSnapshot().metadataRead?.state !== 'error')
          this.state.set({ ...this.state.getSnapshot(), metadataRead: undefined })
      }
    }
  }
}
