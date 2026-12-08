/** Member-owned settings, drafts, frozen render inputs and verified local results. */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID, createHash } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { reconcileSubtitleCueWords } from './selection-plan-contract.js'
import { reviseAuthoredCues, sealedFrameRanges } from './authored-cue-revision.js'
import { deriveAuthoredCueTimeline } from './authored-cue-timeline.js'
import { compileDialoguePlan, projectDialoguePlan, projectSubtitleCueEdits, type TimedCue } from './dialogue.ts'
import { checkSelectionPlan, isPlanRejection, planRejectionError, visualFullSourceProjection } from './selection-plan-contract.js'
import { classicEditing } from './editing.js'
import { profileVideoRequest, recordPerformance } from './performance.ts'
import { wechatShortTitleIssue } from './wechat-short-title.ts'
import { constants } from 'node:fs'
import { mkdir, lstat, open, readdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { readCoverSourceAccess, hasPreFreezeFields, isSubtitleSource, subtitleSourceV1Field, validateContentText, safeError, safeValidationContext, invalidField, validateRequest, validationField, requestActions, RequestValidationError } from './validation.ts'
import { VideoSettingsStore, memberGenerationConcurrency, validGenerationConcurrency } from './store.ts'
import { audioTailClockPolicy, verifyAudioTailClock, verifyAudioTailGraph, editingSelectionFrames, editingOutputAudio, verifySourceCopy, verifyEditedCoverDecode } from './audio-tail-clock.ts'
import type { OriginalRenderOperation, RunReportSelector, RunReportEnvelope, RunReportStopRequest, RunReportStopResult, RunReportAccountRequest, RunReportRegenerateRequest, RunReportRegenerateResult } from './types.ts'
import type { VideoSettingsState, TaskState, StoredSource } from './store.ts'
import type { MediaReadiness, SemanticSelectionPlan, SemanticSelectionContext, VisualSelectionContext, SelectionFrameEvidence, GenerationReadiness, MediaComposition, MediaIngest, AsrReviewEvidence, AsrPreparationView, AsrDiagnostic } from './types.ts'
import { canonicalJson, createDefaultStyles, styleSha256, validateStyles, validateTarget, getStyle, setStyle, patchStyle, copyStyle, styleChanges, targetKey, targetFromKey, subtitleDefaults } from './style.ts'
import type { SubtitleStyle, EditingPreferences, RendererEditing, GenerationPlan, PlanInspection, ExecutionReservationInput, ExecutionReservation, ExecutionEvent, GenerationPreparationRequest, JsonValue, VideoWorkActionRequest, SubtitleRevision, WorkWord, VideoWorksRequest, VideoWorksResponse, Clip, Artifact, Content, Draft, DraftRef, FontPin, Preview, RenderFacts, RenderWarning, DurationFailureDetails, RenderReceipt, RenderSnapshot, RendererCapabilities, RendererIdentity, RendererInput, RendererResult, Source, SourceFile, Styles, Target, TaskRef, VideoSettingsContext, VideoSettingsRequest, VideoSettingsResponse, VideoSettingsSuccess } from './types.ts'

const PRE_MEDIA_PLAN_REASONS: Record<string, [string, string]> = {
  SELECTION_PLAN_INVALID: ['selectionPlan', '选段计划的字段或内容不符合共享校验规则'],
  SELECTION_TRANSCRIPT_CHANGED: ['selectionPlan.transcriptSha256', 'transcriptSha256 须与当前准备的转写一致'],
  DIALOGUE_REVIEW_REQUIRED: ['selectionPlan.dialogue', '本次计划必须包含完整的 dialogue 校对与分句'],
  DIALOGUE_PLAN_INVALID: ['selectionPlan.dialogue', 'dialogue 的字段、分句或校对内容不符合共享校验规则'],
  SELECTION_HAS_NO_SPEECH: ['selectionPlan.ranges', 'ranges 没有完整保留的可发声词'],
  SELECTION_PLAN_EMPTY_SPEECH: ['selectionPlan.ranges', 'ranges 没有完整保留的可发声词'],
  SELECTION_DURATION_MISMATCH: ['selectionPlan.ranges', '保留时长不在本次目标范围内'],
  SELECTION_SOURCE_MISMATCH: ['selectionSources', '各素材选段必须与原计划 clips 一致'],
  SELECTION_VISUAL_RENDER_UNAVAILABLE: ['selectionPlan.basis', '当前渲染路径不接受纯画面计划'],
  SELECTION_VISUAL_SPEECH_REQUIRED: ['selectionPlan.basis', '原任务仍有字幕或对白义务，纯画面计划不能代替语音证据'],
  AUTHORED_SELECTION_MUST_PRESERVE_SOURCE: ['selectionPlan', '已有明确时序字幕时须保留原素材、原速度和完整词序列'],
}
function reasonedPlanError(error: unknown): unknown {
  if (isPlanRejection(error) || !(error instanceof Error) || !('code' in error)) return error
  const code = String(error.code)
  if (code === 'SELECTION_CROSSES_WORD') {
    Object.assign(error, { field: 'selectionPlan.ranges', expected: '切点位于词与词之间，不穿词',
      hint: '未开始制作。保留原 ranges 的其他部分，只把冲突切点移到词与词之间后重新提交。', retryable: true,
      execution: { state: 'NOT_STARTED' }, planRejection: true, planField: 'selectionPlan.ranges',
      planReason: '选段切点落在一个词的中间，须移动到词与词之间' })
    return error
  }
  const item = PRE_MEDIA_PLAN_REASONS[code]
  return item ? planRejectionError(code, item[0], item[1], { details: (error as { details?: unknown }).details as never }) : error
}

export interface CapturedOwner {
  accountOwner: { platformOrigin: string; memberId: string }
  generation: string
  ownerEpoch?: string
  assertCurrent(): void
}
// The renderer's legacy alias is also exposed to readiness and snapshot projection.
// Preserve the selected ID and use only the actual catalog entry and its verified file.
const FONT_ALIASES: Record<string, string> = { 'pingfang-sc-semibold': 'noto-sans-cjk-sc-bold' }
function resolvedFontCatalog(fonts: RendererCapabilities['fonts']): RendererCapabilities['fonts'] {
  return [...fonts.filter(font => !Object.hasOwn(FONT_ALIASES, font.fontId)),
    ...Object.entries(FONT_ALIASES).flatMap(([fontId, target]) => {
      const font = fonts.find(entry => entry.fontId === target)
      return font ? [{ ...font, fontId }] : []
    })]
}
// Both catalogs and their physical files have already been verified by verifyInput.
function relocatedWriterFonts(fonts: FontPin[], recordedFfmpeg: string, currentFfmpeg: string): FontPin[] {
  const executable = '/packages/dsh-media-runtime-darwin-arm64/bin/ffmpeg'
  const packagedExecutable = '.app/Contents/Resources/baishang-entry/app/input' + executable
  if (!recordedFfmpeg.endsWith(packagedExecutable) || !currentFfmpeg.endsWith(packagedExecutable)) return fonts
  const directory = 'preset/skills/video-ip-cover-packaging/assets/fonts'
  const oldFonts = join(recordedFfmpeg.slice(0, -executable.length), directory)
  const newFonts = join(currentFfmpeg.slice(0, -executable.length), directory)
  return fonts.map(font => (font.fontId === 'classic-cover-title' || font.fontId === 'classic-cover-subtitle')
    && dirname(font.path) === oldFonts ? { ...font, path: join(newFonts, basename(font.path)) } : font)
}
export interface OwnedSession {
  id: string
  cwd: string
  accountOwner: CapturedOwner['accountOwner']
  currentTask: TaskRef | null
  /** Host-only alternative when the newest delivery is a proven default-session failure. */
  currentTaskFallback?: TaskRef | null
}
type RenderRequest = Extract<VideoSettingsRequest, { action: 'render' }>
interface RenderAdmission { revision?: number; inputDigest?: string; phase?: 'CLAIMED' | 'UNCONFIRMED' | 'EFFECTS_POSSIBLE' }

interface RenderSelection {
  styles: Styles
  fonts: FontPin[]
  composition?: MediaComposition
  ingest?: MediaIngest
  source: RendererInput['source']
  content: RendererInput['content']
  editing?: RendererEditing
  defaultsRevision: string
  fontFallbacks?: { originalFontId:string;replacementFontId:string;reason:'MISSING_GLYPHS';sha256:string }[]
}
/** Host configuration pins, never accepted from a tool or Remote request. */
export interface AsrRuntime { runtimeManifest: SourceFile; worker: SourceFile; producer: SourceFile }

/** Verified old attempt pins. Recovery never executes the old producer. */
export interface AsrReprocessParent {
  attemptId: string
  request: SourceFile
  process: SourceFile
  failure: SourceFile
  rawResult: SourceFile
  runtimeManifest: SourceFile
  worker: SourceFile
  producer: SourceFile
  model: JsonValue
}
export interface AsrProcessing {
  kind: 'raw-reprocess'
  parentAttemptId: string
  processingRevision: string
  runtime: AsrRuntime
  parent: AsrReprocessParent
}
/** Immutable inputs claimed before analysis; retry uses these same inputs. */
export interface AsrSelection {
  request: Omit<RenderRequest, 'ownerEpoch'>
  selected: RenderSelection
  sourceBinding: RenderSnapshot['sourceBinding']
  cwd: string
  rendererIdentity: RendererCapabilities['rendererIdentity']
  runtime: RendererInput['runtime']
  asrRuntime: AsrRuntime
}
/** Controlled adapter result, with original on-disk evidence retained by the ledger. */
export interface AsrResult {
  processSettled?: boolean
  binding?: { ownerKey: string; sessionId: string; taskId: string; operationId: string }
  inference?: boolean
  status: 'TRANSCRIBED_NOT_QC' | 'FAILED' | 'UNKNOWN'
  code?: string
  semanticQC?: 'UNVERIFIED'
  warnings?: JsonValue[]
  emptyResult?: boolean
  content?: { transcriptRefs: SourceFile[]; wav: SourceFile }
  request?: SourceFile
  analysisFailure?: SourceFile
  recognition?: JsonValue
  reprocess?: AsrReprocessParent
  reusedInference?: boolean
  parentAttemptId?: string
  processingRevision?: string
  recoveryReason?: string
  diagnostic?: AsrDiagnostic
  normalizationRevision?: string
}
interface AsrAttempt {
  writer?: { pid: number; instanceId: string }
  processing?: AsrProcessing
  attemptId: string
  status: AsrPreparationView['status']
  stage: AsrPreparationView['stage']
  errorCode: string | null
  analysisRun?: JsonValue
  analysis?: JsonValue
  parameters?: JsonValue
  result?: AsrResult
  evidence?: AsrReviewEvidence
  hostAdopted: boolean
  frameEvidence?: SelectionFrameEvidence
}
/** Internal member-ledger record; read projections omit its private file bindings. */
export interface AsrPreparationRecord {
  ownerKey: string
  task: TaskRef
  cwd: string
  operationId: string
  intentDigest: string
  selection: AsrSelection
  selectionPlan?: SemanticSelectionPlan
  /** Read-only projection of verified predecessor records; never persisted as a new attempt. */
  recoveryHistory?: AsrPreparationView['attempts']
  migrationFrom?: { operationId: string; attemptId: string; intentDigest: string; failureObservation: AsrFailureObservation }
  migratedTo?: string
  currentAttemptId: string
  attempts: AsrAttempt[]
  cancelled: boolean
  render: { workId: string; version: number; reservationId: string } | null
}
type AsrControl = { captured: CapturedOwner; caller?: Caller | undefined; signal: AbortSignal; assertCurrent(): Promise<void> }
interface AsrFailureObservation { result: AsrResult; writer: { pid: number; instanceId: string }; writerQuiescent: true }
/** Host-verified adoption for the exact files supplied to an explicit version redo. */
interface InheritedAsr { composition?: MediaComposition; ingest?: MediaIngest; pauseAsr?: RendererInput['pauseAsr']; evidence: AsrReviewEvidence; source: RendererInput['source']; content: RendererInput['content']; sourceBinding: RenderSnapshot['sourceBinding'] }
/** Private Host adapter envelope. Never returned by a tool or Remote method. */
interface GenerationPreparationResult {
  preparation: JsonValue
  preparationBinding: { providerBinding: JsonValue; roleBindings: JsonValue[] }
}
export type NamedGenerationPreparation = Omit<GenerationPreparationRequest, 'settingsDraft'> & {
  selection: { characterNames?: string[]; durationSeconds?: number; count?: number; model?: string; resolution?: string; ratio?: string; generateAudio?: boolean; presentation?: GenerationPlan['presentation']; taskType?: GenerationPlan['taskType']; format?: GenerationPlan['format']; watermark?: boolean; returnLastFrame?: boolean; references?: GenerationPlan['references'] }
}
/** App-owned adapters use the existing membership, upload, renderer and Host-run owners. */
export interface VideoSettingsBindings {
  /**
  * Host adapter for stopRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportStopResult>
  */
  stopRunReport?(this: void, request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>
  /**
  * Host adapter for regenerateRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportRegenerateResult>
  */
  regenerateRunReport?(this: void, request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>
  /**
  * Host adapter for readRunReportAccount.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<JsonValue>
  */
  readRunReportAccount?(this: void, request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>
  /**
  * Host adapter for readRunReport.
  * @param request - exact operation request
  * @param signal - caller cancellation for this operation
  * @returns - Promise<RunReportEnvelope[]>
  */
  readRunReport?(this: void, request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>
  root: string
  asrRuntime?: AsrRuntime
  /**
  * Host adapter for asrPreparation.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>
  */
  asrPreparation?(
    input: JsonValue,
    captured: CapturedOwner,
    caller?: Caller,
    signal?: AbortSignal
  ): Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>
  /**
  * Host adapter for prepareSelectionFrames.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<SelectionFrameEvidence>
  */
  prepareSelectionFrames?(
    input: { task: TaskRef; operationId: string; attemptId: string; selection: AsrSelection; timestamps: number[] },
    options: AsrControl & { assertFrameCommit(record: AsrPreparationRecord): Promise<void> }
  ): Promise<SelectionFrameEvidence>
  /**
  * Host adapter for prepareAsr.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<AsrResult>
  */
  prepareAsr?(
    input: { task: TaskRef; operationId: string; attemptId: string; selection: AsrSelection; processing?: AsrProcessing },
    options: AsrControl
  ): Promise<AsrResult>
  /**
  * Host adapter for recoverAsr.
  * @param record - exact operation input
  * @param options - operation options
  * @returns - Promise<AsrResult>
  */
  recoverAsr?(
    record: AsrPreparationRecord, options: AsrControl & { failureOnly?: boolean; sealedSelectionRead?: boolean }
  ): Promise<AsrResult>
  /**
   * Check the frozen ASR producer against the installed desktop media roles for a read.
   * @param selection - The original operation's input and runtime pins.
   * @returns Whether the input normalization and signed runtime pins match the recorded producer.
   */
  canReadSealedSelection?(selection: AsrSelection): boolean
  /**
  * Host adapter for cancelAsr.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @returns - completion after this operation settles
  */
  cancelAsr?(input: { task: TaskRef; operationId: string; attemptId: string }, captured: CapturedOwner): Promise<void>
  /**
  * Host adapter for works.
  * @param request - exact operation request
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Promise<VideoWorksResponse>
  */
  works?(this: void, request: VideoWorksRequest, caller?: { sessionId: string }, signal?: AbortSignal): Promise<VideoWorksResponse>
  /**
  * Host adapter for generationReadiness.
  * @param captured - captured owner and current authority
  * @param control - cancellation and current-owner checks
  * @returns - Promise<GenerationReadiness>
  */
  generationReadiness?(captured: CapturedOwner, control: { signal: AbortSignal }): Promise<GenerationReadiness>
  /**
  * Explicit setup refresh; the Host owns dependency pins and the attachment storage root.
Host adapter operation with explicit owner and input authority.
  * @param captured - captured owner and current authority
  * @param control - cancellation and current-owner checks
  * @returns - Promise<MediaReadiness>
  */
  mediaReadiness?(captured: CapturedOwner, control: { signal: AbortSignal
    assertCurrent(): void
    directories: { materials: string | null; output: string | null } }): Promise<MediaReadiness>
  /**
  * Host adapter for captureOwner.
  * @returns - CapturedOwner
  */
  captureOwner(): CapturedOwner
  /**
  * Host adapter for captureGenerationOwner.
  * @returns - CapturedOwner
  */
  captureGenerationOwner?(): CapturedOwner
  /**
  * Host policy for transcript/WAV bytes, separate from trusted runtime/font pins.
Host adapter operation with explicit owner and input authority.
  * @param path - allowed content-read path
  * @returns - completion after this operation settles
   * @param options - Set directory when validating a directory instead of a content file.
   */
  assertContentReadPath(path: string, options?: { directory?: boolean }): void
  /**
  * Accept a render dialogue pin only when the Host generation binding issued it for this request.
  * @param request - render request carrying lockedDialogue
  * @param caller - originating session or call identity
  * @returns - release for the accepted issue, called when the render settles
  */
  assertGenerationDialogue(request: Extract<VideoSettingsRequest, { action: 'render' }>, caller?: Caller): Promise<() => void>
  /**
  * Host adapter for session.
  * @param id - requested detail identity
  * @param includeTaskContext - exact operation input
  * @returns - OwnedSession | undefined
  */
  session(id: string, includeTaskContext?: boolean): OwnedSession | undefined
  /**
  * Host adapter for resolveUpload.
  * @param sessionId - owning Session identity
  * @param receiptId - exact operation input
  * @param verifyBytes - exact operation input
  * @returns - Promise<{ path: string; sha256: string; kind: 'image' | 'video' | 'audio' }>
  */
  resolveUpload(sessionId: string, receiptId: string, verifyBytes?: boolean): Promise<{ path: string; sha256: string; kind: 'image' | 'video' | 'audio' }>
  /**
  * Host adapter for resolveEditedCover.
  * @param sessionId - owning Session identity
  * @param receipts - exact edited-cover receipts
  * @param expected - exact operation input
  * @returns - Promise<import('./types.ts').EditedCover>
  */
  resolveEditedCover?(sessionId: string, receipts: { imageReceiptId:string;projectReceiptId:string }, expected: import('./types.ts').EditedCoverBinding): Promise<import('./types.ts').EditedCover>
  /**
  * Host adapter for captureUploadAuthority.
  * @param sessionId - owning Session identity
  * @param receiptId - exact operation input
  * @param expected - exact operation input
  * @returns - { binding: JsonValue; check(): void }
  */
  captureUploadAuthority?(sessionId: string, receiptId: string, expected?: JsonValue): { binding: JsonValue; check(): void }
  /**
  * Host adapter for prepareGeneration.
  * @param plan - exact operation input
  * @param input - exact adapter input
  * @param reservation - exact operation input
  * @param options - operation options
  * @returns - Promise<GenerationPreparationResult>
  */
  prepareGeneration?(
    plan: GenerationPlan,
    input: GenerationPreparationRequest,
    reservation: ExecutionReservation,
    options: {
      captured: CapturedOwner
      signal?: AbortSignal
      readHuman: () => unknown
      sourceFiles: { basePrompt: SourceFile; dialogue?: SourceFile; rights?: SourceFile }
      referenceBindings?: { sourceId:string;kind:string;path:string;sha256?:string;role?:string }[]
    }
  ): Promise<GenerationPreparationResult>
  /**
  * Host adapter for resolveGenerationSelection.
  * @param selection - exact operation input
  * @param options - operation options
  * @returns - Promise<{ plan: GenerationPlan; check(): void; assertCurrent(): Promise<void> }>
  */
  resolveGenerationSelection?(selection: NamedGenerationPreparation['selection'], options: { captured: CapturedOwner; sessionId: string; signal: AbortSignal; defaults: GenerationPlan; readHuman: () => unknown }): Promise<{ plan: GenerationPlan; check(): void; assertCurrent(): Promise<void> }>
  /**
  * Host adapter for readTaskDisplayInputs.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param options - operation options
  * @returns - Promise<null | {
  content: RendererInput['content']; subtitleDisplay?: RendererInput['subtitleDisplay']; check(): void; assertCurrent(): Promise<void>
  }>
  */
  readTaskDisplayInputs?: (this: VideoSettingsBindings, input: { ingest?: MediaIngest; sentenceEnds?: number[]; mode: 'final' | 'preview'; targets?: Target[]; task: TaskRef; operationId: string; source: RendererInput['source']; content: RendererInput['content']; subtitleRevision?: RendererInput['subtitleRevision'] },
    captured: CapturedOwner, options: { signal: AbortSignal; assertCurrent(): Promise<void>; historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'> }) => Promise<null | {
      content: RendererInput['content']
      subtitleDisplay?: RendererInput['subtitleDisplay']
      check(): void
      assertCurrent(): Promise<void>
    }>
  /**
  * Host adapter for reserveExecution.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @param authoredCueRevision - Host-only proof of a checked authored cue revision
  * @returns - Promise<ExecutionReservation>
  */
  reserveExecution?(
    input: ExecutionReservationInput,
    captured: CapturedOwner,
    caller?: Caller,
    signal?: AbortSignal,
    authoredCueRevision?: AuthoredCueRevisionProof,
  ): Promise<ExecutionReservation>
  /**
  * Host adapter for lookupExecution.
  * @param input - exact adapter input
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @returns - Matching reservation, request and authority to recheck it, or undefined if it was not reserved.
  */
  lookupExecution?(
    input: { task: TaskRef; operationId: string; renderRequestDigest: string },
    captured: CapturedOwner,
    caller?: Caller,
    signal?: AbortSignal
  ): Promise<{
    reservation: ExecutionReservation
    requestDigest: string
    snapshot: JsonValue
    inputAuthorityRevision?: number
    inputUploadBindings?: JsonValue
    inputAuthorityDependencies?: JsonValue
    assertCurrent(): Promise<void>
  } | undefined>
  /**
   * Resolve the existing member work operation for a read-only status response.
   * @param input - Task and existing operation to look up.
   * @param captured - Member who issued the request.
   * @param caller - Originating Session when available.
   * @param signal - Optional cancellation of this read.
   * @returns The original operation or null when no matching operation is available.
   */
  readRenderOperation?(
    input: { task: TaskRef; operationId: string }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal,
  ): Promise<OriginalRenderOperation | null>

  /**
  * Host adapter for ingestExecution.
  * @param event - Remote event name
  * @param captured - captured owner and current authority
  * @param signal - caller cancellation for this operation
  * @param caller - originating session or call identity
  * @param commitAuthority - exact operation input
  * @returns - the exact owner’s result after settlement
  */
  ingestExecution?(
    event: ExecutionEvent,
    captured: CapturedOwner,
    signal?: AbortSignal,
    caller?: Caller,
    commitAuthority?: { revision: number; uploadBindings: JsonValue; dependencies: JsonValue; check(): void }
  ): Promise<unknown>
  /**
  * Host adapter for inspectPlan.
  * @param plan - exact operation input
  * @param options - operation options
  * @returns - Promise<PlanInspection>
  */
  inspectPlan?(
    plan: GenerationPlan,
    options: { captured: CapturedOwner; draftId: string; sessionId?: string; signal?: AbortSignal }
  ): Promise<PlanInspection>
  /**
  * Host adapter for taskHistory.
  * @param task - exact task identity
  * @param captured - captured owner and current authority
  * @param caller - originating session or call identity
  * @param version - exact operation input
  * @param signal - caller cancellation for this operation
  * @param inputs - exact operation input
  * @returns - Recorded task history, including any generated source or frozen settings for this version.
  */
  taskHistory?(task: TaskRef, captured: CapturedOwner, caller?: Caller, version?: number, signal?: AbortSignal, inputs?: Pick<RendererInput, 'source' | 'content'> & { composition?: MediaComposition; ingest?: MediaIngest }): Promise<{ exists: boolean; canInitializeDefaults?: boolean; canAdoptDefaults?: boolean; generatedSource?: { version: number; sha256: string }; frozen?: { styles: Styles; revision: string; version: number; asr?: InheritedAsr } }>
  /**
  * Host adapter for prepareComposition.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<MediaComposition>
  */
  prepareComposition(input: MediaComposition['input'], options: { signal: AbortSignal; assertCurrent(): Promise<void>; assertTick?(): Promise<void>; operationId: string }): Promise<MediaComposition>
  /**
  * Host adapter for verifyComposition.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - completion after this operation settles
  */
  verifyComposition(
    input: MediaComposition,
    options: { signal: AbortSignal; assertCurrent(): Promise<void>; assertTick?(): Promise<void> }
  ): Promise<void>
  /**
   * Read the verified ingest from a completed generation for this render.
   * @param request - Render request carrying the original source.
   * @param options - Member, Session, cancellation and current-authority checks.
   * @returns The recorded media ingest for the original source.
   */
  readCompletedGenerationIngest?(
    request: RenderRequest,
    options: { captured: CapturedOwner; caller?: Caller; signal: AbortSignal; assertCurrent(): void | Promise<void> }
  ): Promise<MediaIngest>
  /**
   * Check whether the local render writer can accept this operation.
   * @param request - Render operation and its frozen inputs.
   * @param options - Member, Session, cancellation and current-authority checks.
   * @returns Resolves after the Host admits the writer.
   */
  checkRenderAdmission?(
    request: RenderRequest,
    options: { captured: CapturedOwner; caller?: Caller; signal: AbortSignal; assertCurrent(): void | Promise<void> }
  ): Promise<void>
  /**
  * Host adapter for prepareIngest.
  * @param source - original source or admission owner
  * @param options - operation options
  * @returns - Promise<MediaIngest>
  */
  prepareIngest(source: MediaIngest['originalSource'], options: { renderRequest?: RenderRequest; captured?: CapturedOwner; caller?: Caller; signal: AbortSignal; assertCurrent(): Promise<void>; assertTick?(): Promise<void>; durationSeconds: number; operationId: string; sourceTracks?: { video?: number; audio?: number } }): Promise<MediaIngest>
  /**
  * Host adapter for verifyIngest.
  * @param ingest - exact operation input
  * @param options - operation options
  * @returns - completion after this operation settles
  */
  verifyIngest(ingest: MediaIngest, options: { signal: AbortSignal; assertCurrent(): Promise<void>; assertTick?(): Promise<void>; confirmedImplementation?: ConfirmedWriter['implementation']; historicalProducer?: { rendererIdentity: RendererCapabilities['rendererIdentity']; runtime: RendererInput['runtime'] } }): Promise<void>
  /**
  * Host adapter for inspectSource.
  * @param source - original source or admission owner
  * @param options - operation options
  * @returns - Promise<RenderSnapshot['sourceInspection']>
  */
  inspectSource(source: RendererInput['source'], options: { signal: AbortSignal; assertCurrent(): Promise<void>; sourceTracks?: { video?: number; audio?: number } }): Promise<RenderSnapshot['sourceInspection']>
  /**
  * Host adapter for capabilities.
  * @param options - operation options
  * @returns - Promise<RendererCapabilities>
  */
  capabilities(options?: { signal?: AbortSignal }): Promise<RendererCapabilities>
  /**
  * Host adapter for fontCatalog.
  * @param options - operation options
  * @returns - Promise<Pick<RendererCapabilities,'fonts'|'limits'>>
  */
  fontCatalog?(options: { signal:AbortSignal }): Promise<Pick<RendererCapabilities,'fonts'|'limits'>>
  /**
  * Host adapter for fontCoverage.
  * @param fonts - exact operation input
  * @param text - exact operation input
  * @param control - cancellation and current-owner checks
  * @returns - Promise<{fontId:string;sha256:string;faceIndex:number;state:'SUPPORTED'|'MISSING'|'UNAVAILABLE'}[]>
  */
  fontCoverage?(fonts:FontPin[],text:string,control:{ signal:AbortSignal;assertCurrent():Promise<void> }):Promise<{ fontId:string;sha256:string;faceIndex:number;state:'SUPPORTED'|'MISSING'|'UNAVAILABLE' }[]>
  /**
  * Host adapter for prepareExecution.
  * @param input - exact adapter input
  * @param control - cancellation and current-owner checks
  * @returns - completion after this operation settles
  */
  prepareExecution(input: RendererInput, control: { signal: AbortSignal }): Promise<void>
  /**
  * Host adapter for releaseExecution.
  * @param input - exact adapter input
  * @returns - completion after this operation settles
  */
  releaseExecution(input: RendererInput): void
  /**
  * Read the retained evidence of a stopped renderer under its original owner.
  * @param input - The original renderer input and execution binding.
  * @param captured - The captured owner of the stopped operation.
  * @returns Evidence for inspection without accepting any partial output.
  */
  retainStoppedRender?(input: RendererInput, captured: CapturedOwner): Promise<unknown>
  /**
  * Host adapter for render.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<RendererResult>
  */
  render(
    input: RendererInput,
    options: {
      signal: AbortSignal
      beforeFreeze(): Promise<void>
      freeze(): Promise<void>
      requestDigest?: string
      onWriterResult?(): void
      assertCurrent?(): Promise<void>
    }
  ): Promise<RendererResult>
  /**
  * Host adapter for finalizeArtifactPublication.
  * @param input - exact adapter input
  * @param options - operation options
  * @returns - Promise<JsonValue>
  */
  finalizeArtifactPublication?(
    input: RendererInput,
    options: { receipt: RenderReceipt; manifest: string; signal: AbortSignal; assertCurrent(): Promise<void> }
  ): Promise<JsonValue>
  /**
  * Host adapter for recoverArtifactPublication.
  * @param reservation - exact operation input
  * @param options - operation options
  * @returns - Promise<{receipt: RenderReceipt; artifactPublication: JsonValue}>
  */
  recoverArtifactPublication?(reservation: ExecutionReservation, options: { recoveryOnly?: boolean; reconcileCancellation?: boolean; task: TaskRef; cwd: string; requestDigest: string; captured: CapturedOwner; signal: AbortSignal; assertCurrent(): Promise<void>; prepare(input: RendererInput, result: RendererResult, confirmedWriter?: ConfirmedWriter): Promise<{ receipt: RenderReceipt; manifest: string }> }): Promise<{ receipt: RenderReceipt; artifactPublication: JsonValue } | { failureCode: 'RENDER_CANCELLED' }>
  /**
  * Host adapter for injectContext.
  * @param sessionId - owning Session identity
  * @param context - exact operation input
  * @returns - completion after this operation settles
  */
  injectContext(sessionId: string, context: VideoSettingsContext | null): Promise<void>
  /**
  * Host adapter for requestSha256.
  * @param input - exact adapter input
  * @returns - string
  */
  requestSha256(input: RendererInput): string
  runtime: RendererInput['runtime']
  /**
  * Host adapter for allocateRun.
  * @param cwd - working directory
  * @param outputDirectory - output directory
  * @returns - Promise<string>
  */
  allocateRun(cwd: string, outputDirectory?: string): Promise<string>
  /**
  * Host adapter for finishRun.
  * @param cwd - working directory
  * @param outputRoot - exact operation input
  * @returns - completion after this operation settles
  */
  finishRun(cwd: string, outputRoot: string): Promise<void>
}
type ConfirmedWriter = {
  rendererSha256: string
  implementation: { sha256: string; files: Array<SourceFile & { bytes: number; role: string }> }
}
type Identity = {
  restoreCoverFrameAdmission?: boolean
  confirmedWriter?: ConfirmedWriter
  generation?: boolean
  readOnlySource?: { sessionId: string; session(): OwnedSession }
  ownerKey: string
  ownerEpoch: string
  captured: CapturedOwner
  check: () => void
  retainUpload?(source: Pick<StoredSource, 'sessionId' | 'receiptId' | 'scope'>): void
  retainDependency?(key: string): void
}
const renderProgress = channel('huizuo.video-settings.render-phase')
type Caller = { sessionId: string; callId?: string; tool?: { name: string; args: unknown } }
export interface BoundVideoExecution {
  ingestMemoTimedOut?: true
  subtitleSourceVersion?: number
  coverSourceVersion?: number
  inheritedEditorCovers?: Artifact[]
  task: TaskRef
  cwd: string
  receipt: RenderReceipt | null
  reservation: ExecutionReservation
  artifacts: { path: string; sha256: string; kind: string }[]
  requestDigest: string
  snapshot?: unknown
  preparationBinding?: JsonValue | null
}
// An old work can retain a source file without all the fields needed to publish a new cover mapping.
type RetainedCoverFile = SourceFile & Record<string, unknown>
interface AuthoredCueRevisionProof {
  baseReservationId: string
  baseRequestDigest: string
  actionSha256: string
  cuesSha256: string
}

interface TrustedRender {
  authoredCueRevision?: AuthoredCueRevisionProof
  pauseAsr?: RendererInput['pauseAsr']
  subtitleCoverPins?: RetainedCoverFile[] | undefined
  coverSource?: RendererInput['coverSource']
  reusedCovers?: RendererInput['reusedCovers']
  /** Private proof from a verified completed work; never accepted from tool or renderer input. */
  publicationVideo?: { workId: string; version: number; path: string; sha256: string }
  composition?: MediaComposition
  clip?: Clip
  ingest?: MediaIngest
  asr?: AsrReviewEvidence
  /** Verified producer of the inherited ingest; used only for evidence verification, never execution. */
  historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>
  defaultsRevision: string
  styles: Styles
  source: RendererInput['source']
  sourceBinding?: RenderSnapshot['sourceBinding']
  content: RendererInput['content']
  editing: RendererEditing | null | undefined
  subtitleRevision?: SubtitleRevision
  cueEdits?: RenderSnapshot['cueEdits']
  dialoguePlan?: SemanticSelectionPlan
  workActionRequest?: JsonValue
  assertCurrent(verifyBytes?: boolean): Promise<void>
  retainInputs?(id: Identity): Promise<void>
}
type WorkControl = {
  assertWriterNotPrepared?(): Promise<void>
  readBase?(version: number): Promise<BoundVideoExecution>
  signal?: AbortSignal
  assertCurrent(): Promise<void>
  assertFailedWriter?(input: RendererInput): Promise<void>
}
type WorkReadControl = WorkControl & { readSourceSession?(this: void): OwnedSession }
type WorkProofread = { sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[]; playbackSha256?: string }
type Payload = VideoSettingsSuccess extends infer T ? T extends VideoSettingsSuccess ? Omit<T, 'ok' | 'ownerKey' | 'ownerEpoch' | 'defaultsRevision'> : never : never
/**
 * The visual fallback for a settled speech failure. It carries the failed
 * preparation view so the caller learns the failure code without a second query.
 */
type DegradedSelectionPayload = Extract<Payload, { action: 'selectionPrepared' }> & {
  preparation: AsrPreparationView
  warnings: { code: string }[]
}
class Rejected extends Error {
  constructor(readonly code: string, readonly draft?: Draft, readonly current?: Styles) { super(code) }
}
// `field` only names which guard refused; the code, message and outcome are those of the plain refusal.
function fail(code: string, field?: string): never {
  throw field === undefined ? new Rejected(code) : Object.assign(new Rejected(code), { field })
}
const clone = <T>(value: T): T => structuredClone(value)
/** Global defaults exclude work-specific music; never rewrite stored task inputs on read. */
function memberDefaults(state: VideoSettingsState): { styles: Styles; revision: string; unselectedFontTargets?: string[] } {
  const styles = subtitleDefaults(state.styles, state.unselectedFontTargets)
  if (styles.editing?.audio.music.mode === 'selected') styles.editing.audio.music = { mode: 'none' }
  return {
    styles,
    revision: styleSha256(styles),
    ...(state.unselectedFontTargets === undefined ? {} : { unselectedFontTargets: clone(state.unselectedFontTargets) }),
  }
}
/** Older frozen editing requests omitted the then-default auto color; project it without rewriting history. */
function frozenStyles(styles: Styles, targets: Target[]): Styles {
  const result = validateStyles(styles)
  if (!result.editing && targets.some(target => target.kind === 'editing')) {
    result.editing = { ...getStyle(result, { kind: 'editing' }) as EditingPreferences, color: { mode: 'auto' } }
    // Neither color nor audio processing may be inferred from today's defaults.
    delete result.editing.audio.loudness
  }
  return result
}
/** Declare legacy audio semantics only in a new execution selection, never in stored history. */
function assertOriginalColor(styles: Styles, targets: Target[], sourceKind?: 'image' | 'video'): void {
  if (sourceKind === 'image') return
  if (!styles.editing && !targets.some(target => target.kind === 'editing')) return
  if ((getStyle(styles, { kind: 'editing' }) as EditingPreferences).color.mode !== 'original')
    throw Object.assign(new Rejected('EDIT_COLOR_ORIGINAL_ONLY'), { field: 'editing.color.mode', expected: 'original' })
}
function executionAudio(styles: Styles): void {
  if (styles.editing && !styles.editing.audio.loudness)
    styles.editing.audio.loudness = { enabled: false, integratedLufs: -16, truePeakDbtp: -1.5, lra: 11 }
}
function defaultRevision(defaults: { styles: Styles; revision: string }, target: Target): string {
  return target.kind === 'cover' || target.kind === 'subtitle' && target.ratio
    ? styleSha256(getStyle(defaults.styles, target)) : defaults.revision
}
const taskKey = (task: TaskRef): string => JSON.stringify([task.sessionId, task.taskId])
const within = (root: string, path: string): boolean => { const rel = relative(root, path); return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../') }
const safeText = (value: unknown, maxLength = 512): value is string => typeof value === 'string' && value.length > 0 && value.length <= maxLength && !/[\u0000-\u001f\u007f]/u.test(value)
const sha = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex')
// Version-one subtitle evidence uses the same source field on transcripts, segments, words and cues.
const subtitleEvidenceSourceField = 'provenance'
function subtitleContentFields(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => ![subtitleEvidenceSourceField, 'evidence', 'confidence'].includes(key)))
}
function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype }
/** Narrow the producer actually adopted from a sealed request; the shape checks stay runtime checks. */
function sealedProducer(snapshot: Record<string, unknown>, runtime: unknown): Pick<AsrSelection, 'rendererIdentity' | 'runtime'> {
  if (!object(runtime)) fail('RENDER_REQUEST_CHANGED')
  const rendererIdentity = snapshot.rendererIdentity, ffmpeg = runtime.ffmpeg, ffprobe = runtime.ffprobe
  if (!sealedRendererIdentity(rendererIdentity) || !sealedRuntimeFile(ffmpeg) || !sealedRuntimeFile(ffprobe)) fail('RENDER_REQUEST_CHANGED')
  return { rendererIdentity, runtime: { ...runtime, ffmpeg, ffprobe } }
}
/** Narrow a JSON array without widening its element type. */
function unknownList(value: unknown): value is unknown[] { return Array.isArray(value) }
/** A sealed renderer identity must carry the recorded v1 shape before it can stand in for a producer. */
function sealedRendererIdentity(value: unknown): value is RendererIdentity {
  return object(value) && value.schemaVersion === 1
    && (value.receiptPolicy === undefined || value.receiptPolicy === 'codec-peak-v1')
    && unknownList(value.files) && value.files.every(file => object(file) && typeof file.path === 'string'
      && typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(file.sha256)
      && typeof file.bytes === 'number' && Number.isSafeInteger(file.bytes) && file.bytes >= 0)
}
/** A sealed runtime role must be a real pinned source path and digest. */
function sealedRuntimeFile(value: unknown): value is SourceFile {
  return object(value) && typeof value.path === 'string' && isAbsolute(value.path) && resolve(value.path) === value.path
    && typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(value.sha256)
}
/** Final public boundary: never project arbitrary diagnostic strings from a receipt. */
function isAsrDiagnostic(value: unknown, code?: string): value is AsrDiagnostic {
  if (!object(value) || Object.keys(value).sort().join(',') !== 'actual,constraint,field,indexSpace,reason,schemaVersion,segmentIndex,stage,wordIndex'
    || value.schemaVersion !== 1 || value.reason !== code || !['ASR_RESULT_INVALID', 'ASR_RESULT_TEXT_INVALID', 'ASR_WORD_TIMESTAMPS_MISSING',
    'ASR_TIMESTAMPS_INVALID', 'ASR_WORD_TIMESTAMPS_INVALID', 'ASR_WORD_PROBABILITY_INVALID', 'ASR_TIMING_GROUPS_CONFLICT', 'ASR_WINDOW_TIMESTAMP_OUT_OF_RANGE'].includes(code ?? '')
    || !['TRANSCRIPT_VALIDATING', 'TIMESTAMP_NORMALIZATION'].includes(value.stage as string)
    || value.indexSpace !== 'ORIGINAL_ASR_SEGMENT_WORDS'
    || ![value.segmentIndex, value.wordIndex].every(index => index === null || typeof index === 'number' && Number.isSafeInteger(index) && index >= 0)
    || !['result', 'text', 'segments', 'segment', 'words', 'word', 'start', 'end', 'probability', 'timing_groups'].includes(value.field as string)) return false
  const actual = value.actual
  const safeActual = actual === null || typeof actual === 'boolean' || typeof actual === 'number' && Number.isFinite(actual) && Math.abs(actual) <= 1e100
    || object(actual) && (actual.type === 'unsupported' && Object.keys(actual).join(',') === 'type'
      || actual.type === 'number' && Object.keys(actual).sort().join(',') === 'finite,type' && typeof actual.finite === 'boolean'
      || ['string', 'array', 'object'].includes(actual.type as string) && Object.keys(actual).sort().join(',') === 'length,type'
        && typeof actual.length === 'number' && Number.isSafeInteger(actual.length) && actual.length >= 0)
  const constraints = ['object required', 'str required', 'list required', 'no control characters', 'nonempty text requires timed words',
    'finite number required; boolean excluded', 'start >= 0', 'end >= start', 'end > start',
    'segment start >= previous segment end minus 1e-8', 'nonblank string, at most 4096 characters, no control characters',
    'word start >= previous word end minus 1e-8', 'finite number in [0, 1]; boolean excluded',
    'zero-duration words require an adjacent positive interval with an exact shared boundary in the same segment',
    'grouped word at most 4096 characters', 'existing timing_groups must not be overwritten']
  const window = typeof value.constraint === 'string' && value.constraint.length <= 100
    ? /^end <= sampled window duration ([0-9]+(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?) seconds$/u.exec(value.constraint) : null
  if (!safeActual || typeof value.constraint !== 'string' || !(constraints.includes(value.constraint)
    || window && Number.isFinite(Number(window[1])) && Number(window[1]) >= 0 && Number(window[1]) <= 1e100)) return false
  return true
}
function safeAsrDiagnostic(value: unknown, code?: string): AsrDiagnostic | null {
  return isAsrDiagnostic(value, code) ? clone(value) : null
}

function exact(value: unknown, keys: string[]): asserts value is object {
  if (!object(value) || Object.keys(value).some(key => !keys.includes(key))) fail('INVALID_REQUEST')
}
function checkTask(task: TaskRef): void { exact(task, ['sessionId', 'taskId']); if (!safeText(task.sessionId) || !safeText(task.taskId)) fail('TASK_NOT_OWNED') }
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
/**
 * One request proves the same original file many times. The bytes are read once per request; every
 * later proof re-checks the identity of the very same read-only handle instead of re-reading them.
 */
type PinIdentity = { dev: bigint; ino: bigint; mode: bigint; uid: bigint; nlink: bigint; size: bigint; mtimeNs: bigint; ctimeNs: bigint }
type PinProof = { fd: Awaited<ReturnType<typeof open>>; identity: PinIdentity; sha256: string }
type PinScope = {
  ownerKey: string
  ownerEpoch: string
  callerSessionId: string
  taskSessionId: string
  proofs: Map<string, PinProof>
  dispose(): Promise<void>
}
const pinScopes = new AsyncLocalStorage<PinScope>()
const pinFields = ['dev', 'ino', 'mode', 'uid', 'nlink', 'size', 'mtimeNs', 'ctimeNs'] as const
const pinIdentity = (value: { [K in typeof pinFields[number]]: bigint }): PinIdentity => ({
  dev: value.dev, ino: value.ino, mode: value.mode, uid: value.uid,
  nlink: value.nlink, size: value.size, mtimeNs: value.mtimeNs, ctimeNs: value.ctimeNs,
})
const samePinIdentity = (left: PinIdentity, right: PinIdentity): boolean => pinFields.every(key => left[key] === right[key])
/** The scope carries the owner, the epoch, the caller and the work session that authorized the pins. */
function openPinScope(id: Identity, caller: Caller | undefined, taskSessionId: string): PinScope {
  const proofs = new Map<string, PinProof>()
  return {
    ownerKey: id.ownerKey, ownerEpoch: id.ownerEpoch, callerSessionId: caller?.sessionId ?? '', taskSessionId, proofs,
    dispose: async () => {
      const held = [...proofs.values()]; proofs.clear()
      for (const proof of held) { try { await proof.fd.close() } catch { /* the handle is already gone */ } }
    },
  }
}
const pinKey = (scope: PinScope, file: SourceFile, allowHardlinks: boolean): string =>
  [scope.ownerKey, scope.ownerEpoch, scope.callerSessionId, scope.taskSessionId, file.path, file.sha256, allowHardlinks ? '1' : '0'].join('\u0000')
/** Re-hash the opened canonical regular file; a swapped FIFO must never block. */
export async function pinnedFile(file: SourceFile, allowHardlinks = false): Promise<void> {
  if (!isAbsolute(file.path) || resolve(file.path) !== file.path || !/^[a-f0-9]{64}$/u.test(file.sha256)) fail('SOURCE_CHANGED')
  // An isolated evaluation of this one function has no scope store: it proves the file in full.
  const scope = typeof pinScopes === 'undefined' ? undefined : pinScopes.getStore()
  const key = scope ? pinKey(scope, file, allowHardlinks) : ''
  const proven = scope?.proofs.get(key)
  if (proven) {
    // The bytes are already proven in this request; re-prove the identity of the same handle instead.
    const current = await lstat(file.path, { bigint: true })
    if (!current.isFile() || (!allowHardlinks && current.nlink !== 1n) || await realpath(file.path) !== file.path) fail('SOURCE_CHANGED')
    if (!samePinIdentity(proven.identity, pinIdentity(current))) fail('SOURCE_CHANGED')
    const opened = await proven.fd.stat({ bigint: true })
    if (!opened.isFile() || !samePinIdentity(proven.identity, pinIdentity(opened))) fail('SOURCE_CHANGED')
    if (proven.sha256 !== file.sha256) fail('SOURCE_CHANGED')
    return
  }
  const before = await lstat(file.path, { bigint: true })
  if (!before.isFile() || (!allowHardlinks && before.nlink !== 1n) || await realpath(file.path) !== file.path) fail('SOURCE_CHANGED')
  const fd = await open(file.path, readFlags)
  let keep = false
  try {
    const first = await fd.stat({ bigint: true })
    const same = (value: typeof first): boolean => ['dev', 'ino', 'mode', 'uid', 'nlink', 'size', 'mtimeNs', 'ctimeNs']
      .every(key => value[key as keyof typeof first] === before[key as keyof typeof before])
    if (!first.isFile() || !same(first)) fail('SOURCE_CHANGED')
    const hash = createHash('sha256'); let bytes = 0n
    const chunksFromFile: AsyncIterable<Buffer> = fd.createReadStream({ autoClose: false, start: 0 })
    for await (const chunk of chunksFromFile) {
      bytes += BigInt(chunk.length); if (bytes > first.size) fail('SOURCE_CHANGED'); hash.update(chunk)
    }
    if (bytes !== first.size || hash.digest('hex') !== file.sha256 || !same(await fd.stat({ bigint: true }))
      || !same(await lstat(file.path, { bigint: true })) || await realpath(file.path) !== file.path) fail('SOURCE_CHANGED')
    if (scope && !scope.proofs.has(key)) { scope.proofs.set(key, { fd, identity: pinIdentity(first), sha256: file.sha256 }); keep = true }
  } finally { if (!keep) await fd.close() }
}
function mediaKind(path: string): 'image' | 'video' {
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(extname(path).toLowerCase())) return 'image'
  if (['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.lrf'].includes(extname(path).toLowerCase())) return 'video'
  fail('INVALID_SOURCE')
}

const finiteRange = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
function copyJson(value: unknown): JsonValue {
  // canonicalJson verifies a finite, plain, acyclic JSON graph before serializing it.
  return JSON.parse(canonicalJson(value)) as JsonValue
}
function boundedJson(value: unknown): JsonValue {
  const bytes = canonicalJson(value)
  if (Buffer.byteLength(bytes) > 32 * 1024 * 1024) fail('RENDER_EVIDENCE_TOO_LARGE')
  return JSON.parse(bytes) as JsonValue
}
function snapshotBinding(input: RendererInput, target: Target, requestSha256: string): JsonValue {
  const snapshot = Object.fromEntries(['id', 'sha256', 'version', 'defaultsRevision', 'ownerKey', 'sessionId', 'taskId', 'workId', 'displayId', 'operationId', 'reservationId']
    .filter(key => Object.hasOwn(input.snapshot, key)).map(key => [key, input.snapshot[key as keyof RenderSnapshot]]))
  return boundedJson({ snapshot, target, requestSha256, mode: input.mode })
}
function editedArtifact(artifact: Artifact): boolean {
  return ['master', 'video'].includes(artifact.kind) && artifact.role === 'edited-master'
    || artifact.kind === 'video' && artifact.role === 'final-video' && artifact.renderGraphVersion === 1
}
const artifactsHaveSingleFinal = (artifacts: Artifact[]): boolean => artifacts.some(item => item.renderGraphVersion === 1)
/** A currently authorized sample/source may show one style caption, never ASR or final evidence. */
const syntheticSubtitlePreview = (input: RendererInput): boolean => input.mode === 'preview' && input.source.kind === 'video'
  && !!input.snapshot.sourceBinding && Object.keys(input.snapshot.sourceBinding).length === 1
  && ('sampleId' in input.snapshot.sourceBinding && safeText(input.snapshot.sourceBinding.sampleId)
    || 'sourceId' in input.snapshot.sourceBinding && safeText(input.snapshot.sourceBinding.sourceId))
  && !input.editing && !input.clip && !input.subtitleRevision && !input.content.subtitleCues?.length
  && !input.content.transcripts?.length && !input.content.wav && input.snapshot.targets.some(target => target.kind === 'subtitle')
const technicalWarningMessages = {
  BLACK_SPAN: '检测到黑屏片段，请检查成片。',
  FIRST_FRAME_BLACK: '成片首帧为黑屏，请检查开头。',
  SILENCE_SPAN: '检测到静音片段，请检查成片声音。',
  CLIPPED_PCM_SAMPLES: '解码音频出现满幅采样，请检查削波失真。',
  LOUDNESS_TARGET_MISSED: '成片响度或真峰值未达到设定目标，请检查声音。',
} as const

function hasDraftCheck(scope: unknown): scope is { allowsWechatTitleDraft(): unknown } {
  return object(scope) && typeof scope.allowsWechatTitleDraft === 'function'
}

export function validatePlatformCopy(value: NonNullable<Content['platformCopy']>): boolean {
  exact(value,['douyin','wechat_channels','kuaishou'])
  if(!Object.keys(value).length)fail('PLATFORM_COPY_INVALID')
  const title=value.wechat_channels?.title
  const scope: unknown = Reflect.get(globalThis, Symbol.for('huizuo.task-settings.scope.v1'))
  const draft=typeof title==='string' && (!title.trim() || /\p{P}/u.test(title))
    && hasDraftCheck(scope) && scope.allowsWechatTitleDraft() === true
  for(const [platform,fields] of Object.entries(value)) {
    exact(fields,platform==='douyin'?['title','description','lead']:['title','description'])
    for(const key of ['title','description',...(fields.lead===undefined?[]:['lead'])] as const) {
      const text=fields[key as keyof typeof fields]
      const deferredTitle=draft&&platform==='wechat_channels'&&key==='title'
      if(typeof text!=='string'||(!text.trim()&&!deferredTitle)||text.length>(key==='description'?16000:4096)
        ||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text)||key!=='description'&&/[\r\n]/u.test(text))fail('PLATFORM_COPY_INVALID')
    }
    if(platform==='wechat_channels'&&!draft&&/\p{P}/u.test(fields.title))fail('WECHAT_SHORT_TITLE_PUNCTUATION_INVALID')
  }
  return draft
}

export function materializeSelectionCover(record: AsrPreparationRecord, plan: SemanticSelectionPlan): RenderSelection {
  const selected=clone(record.selection.selected)
  if(plan.platformCopy!==undefined){
    if(validatePlatformCopy(plan.platformCopy))selected.content.wechatTitleDraft=true
    if(selected.content.platformCopy!==undefined&&canonicalJson(selected.content.platformCopy)!==canonicalJson(plan.platformCopy))fail('PLATFORM_COPY_CONFLICT')
    selected.content.platformCopy=clone(plan.platformCopy)
  }
  if(plan.cover===undefined)return selected
  exact(plan.cover,['title','subtitle','frame'])
  const attempt=record.attempts.at(-1),evidence=attempt?.frameEvidence
  if(plan.attemptId!==record.currentAttemptId||attempt?.attemptId!==record.currentAttemptId||!evidence
    ||!Object.keys(plan.cover).length)fail('SELECTION_FRAME_NOT_PRESENTED')
  for(const key of ['title','subtitle'] as const){
    const text=plan.cover[key]
    if(text===undefined)continue
    if(typeof text!=='string'||!text.trim()||text.length>4096||/[\u0000-\u0008\u000b-\u001f\u007f]/u.test(text))fail('SELECTION_COVER_INVALID')
    if(!evidence.coverRequirements[key]&&text!==selected.content[key])throw planRejectionError('SELECTION_COVER_INVALID',`selectionPlan.cover.${key}`,'FROZEN_COVER_VALUE',{
      expected:'保留原任务已经固定的封面文字',hint:`省略 cover.${key} 以沿用原值，或填写原任务中完全相同的文字；尚未开始渲染。` })
    selected.content[key]=text
  }
  if(plan.cover.frame){
    const ref=plan.cover.frame
    exact(ref,['operationId','attemptId','frameId'])
    if(ref.operationId!==record.operationId||ref.attemptId!==record.currentAttemptId)fail('SELECTION_FRAME_BINDING_MISMATCH')
    const frame=evidence.frames.find(item=>item.frameId===ref.frameId)
    if(!frame||!plan.ranges.some(range=>range.startSeconds<=frame.observedSeconds&&range.endSeconds>frame.observedSeconds))
      fail('SELECTION_FRAME_NOT_PRESENTED')
    if(!evidence.coverRequirements.frame&&selected.source.frameSeconds!==frame.observedSeconds)fail('SELECTION_COVER_INVALID')
    selected.source.frameSeconds=frame.observedSeconds
  }
  return selected
}

export function validateCoverIntent(content: RendererInput['content'], source: RendererInput['source'], styles: Styles, targets: Target[]): void {
  const covers = targets.filter(target => target.kind === 'cover')
  const firstCover = covers[0]
  if (!firstCover) return
  if(content.editedCover){
    const binding=content.editedCover.binding
    if(targets.length!==1||covers.length!==1||canonicalJson(binding.target)!==canonicalJson(
      { platform:firstCover.platform,orientation:firstCover.orientation },
    )
      ||canonicalJson(binding.canvas)!==canonicalJson((getStyle(styles,firstCover) as import('./types.ts').CoverStyle).canvas))fail('COVER_BINDING_INVALID')
    return
  }
  if (typeof content.title !== 'string' || !content.title.trim() || ['视频', '新作品'].includes(content.title.trim())) fail('COVER_TITLE_REQUIRED')
  if (typeof content.subtitle === 'string' && Array.from(content.subtitle).length > 10) fail('COVER_SUBTITLE_TOO_LONG')
  if (covers.some(target => (getStyle(styles, target) as import('./types.ts').CoverStyle).subtitle.enabled)
    && (typeof content.subtitle !== 'string' || !content.subtitle.trim())) fail('COVER_SUBTITLE_REQUIRED')
  if (source.kind === 'video' && !finiteRange(source.frameSeconds, 0, Number.MAX_SAFE_INTEGER)) fail('COVER_FRAME_REQUIRED')
}

type PixelBounds = [number, number, number, number]
function verifySubtitleDisplay(input: Pick<RendererInput, 'subtitleDisplay' | 'snapshot'> & Partial<Pick<RendererInput, 'content'>>, target: Target, documents: Record<string, unknown>[],
  sourceIndices: number[], cues: unknown, measurements: unknown): void {
  function isIntegerBounds(value: unknown): value is PixelBounds {
    return Array.isArray(value) && value.length === 4
      && Number.isSafeInteger(value[0]) && Number.isSafeInteger(value[1])
      && Number.isSafeInteger(value[2]) && Number.isSafeInteger(value[3])
  }
  const display = input.subtitleDisplay
  if (display === undefined) return
  function bad(): never {return fail('INVALID_RENDER_FACTS')}
  // Same word-boundary, capacity-bounded line choice as the renderer. Connector
  // and orphan boundaries cost more than an additional line; timing is unchanged.
  const particles = new Set(Array.from('吗嘛呢吧啊呀啦了的么哦喔呗嗎麼唄'))
  const linkers = new Set(Array.from('跟和與与及並并而而且然後然后之後因为因為所以按照根據根据把被從从到對对讓让將将'))
  const punctuation = new Set(Array.from(',.?!;:，。？！、；：…—"“”\'‘’()（）《》 '))
  type Score = [number, number, number, number, number]
  const less = (a: Score, b: Score): boolean => {
    for (const i of [0, 1, 2, 3, 4] as const) if (a[i] !== b[i]) return a[i] < b[i]
    return false
  }
  function subtitlePieces(texts: string[], gaps: number[], capacity: number): [number, number][] {
    let offset = 0
    const tokens = texts.map((text) => {
      const characters = Array.from(text)
      const core = characters.filter(character => !punctuation.has(character))
      const token = { offset, length: characters.length, core: core.join(''), coreLength: core.length }
      offset += token.length
      return token
    })
    const wordBoundaries = new Set<number>()
    let wordOffset = 0
    for (const item of new Intl.Segmenter('zh', { granularity: 'word' }).segment(texts.join(''))) {
      wordOffset += Array.from(item.segment).length
      wordBoundaries.add(wordOffset)
    }
    const best: (Score | undefined)[] = [[0, 0, 0, 0, 0]]
    const prior: number[] = []
    for (const [endIndex, last] of tokens.entries()) {
      const end = endIndex + 1, penultimate = tokens[endIndex - 1]
      let size = 0, coreSize = 0
      for (let start = endIndex; start >= 0; start--) {
        const first = tokens[start] ?? bad()
        size += first.length
        coreSize += first.coreLength
        if (size > capacity && end - start > 1) break
        const penalty = Number(!first.core || particles.has(first.core) || coreSize <= 1)
          + Number(start > 0 && !wordBoundaries.has(first.offset))
          + 2 * Number(end > start + 1 && linkers.has(last.core))
          + Number(end > start + 2 && penultimate !== undefined && linkers.has(penultimate.core) && last.coreLength <= 1)
        const previous = tokens[start - 1]
        const joint = previous ? Number(previous.coreLength >= 2) + Number(first.coreLength >= 2) : 0
        const old = best[start] ?? bad()
        const gap = start ? gaps[start] ?? bad() : 0
        const score: Score = [old[0] + penalty, old[1] + 1, old[2] - joint, old[3] - gap, old[4] + size * size]
        const current = best[end]
        if (!current || less(score, current)) { best[end] = score; prior[end] = start }
      }
    }
    const pieces: [number, number][] = []
    for (let end = tokens.length; end > 0;) {
      const start = prior[end] ?? bad()
      pieces.push([start, end])
      end = start
    }
    return pieces.reverse()
  }
  const style = getStyle(input.snapshot.styles, target) as SubtitleStyle
  const units = display.units
  if (!Array.isArray(cues) || !Array.isArray(measurements) || !Array.isArray(units)
    || sourceIndices.some((index, i) => !Number.isSafeInteger(index) || index < 0 || index >= units.length
      || i > 0 && index <= (sourceIndices[i - 1] ?? bad()) || units[index]?.sourceIndex !== index)) bad()
  type Cue = {
    text: string
    start: number
    end: number
    layers?: unknown
    display: { sourceIndices: number[]; text: string; layers?: unknown }
  }
  const expected: Cue[] = []
  let position = 0
  const capacity = style.maxCharsPerLine * style.maxLines
  if (!Number.isSafeInteger(capacity) || capacity < 1) bad()
  for (const document of documents) {
    const words = document.words
    if (!Array.isArray(words)) bad()
    const boundaries = new Set<number>()
    if (document.segments !== undefined) {
      if (!Array.isArray(document.segments)) bad()
      let offset = 0
      const flat: unknown[] = []
      for (const segment of document.segments as unknown[]) {
        if (!object(segment) || !Array.isArray(segment.words)) bad()
        const segmentWords: unknown[] = segment.words
        boundaries.add(offset); offset += segmentWords.length; flat.push(...segmentWords)
      }
      if (canonicalJson(flat) !== canonicalJson(words)) bad()
    }
    let previous = 0
    type Item = {
      word: Record<string, unknown> & { word: string; start: number; end: number }
      sourceIndex: number
      unit: { text: string; layers?: unknown }
    }
    const runs: Item[][] = []
    for (const [index, word] of (words as unknown[]).entries()) {
      if (!object(word) || typeof word.word !== 'string' || typeof word.start !== 'number' || typeof word.end !== 'number'
        || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start || word.start < previous - 1e-8) bad()
      const sourceIndex = sourceIndices[position++]
      if (sourceIndex === undefined) bad()
      const unit = units[sourceIndex]
      if (!unit || typeof unit.text !== 'string') bad()
      // Sentence and layer boundaries are hard; pauses guide rather than force a split.
      const current = runs.at(-1), previousItem = current?.at(-1)
      const item = { word: word as Item['word'], sourceIndex, unit }
      if (current && previousItem && !Object.hasOwn(word, 'layers')
        && !Object.hasOwn(previousItem.word, 'layers') && !boundaries.has(index)) current.push(item)
      else runs.push([item])
      previous = word.end
    }
    for (const run of runs) for (const [a, b] of subtitlePieces(run.map(item => display.basis === 'TRANSCRIPT_WORDS' ? item.unit.text : item.word.word),
      run.map((item, i) => i ? Math.floor((item.word.start - (run[i - 1] ?? bad()).word.end) * 1e3 + .5) : 0), capacity)) {
      const items = run.slice(a, b), firstItem = items[0], lastItem = items.at(-1)
      if (!firstItem || !lastItem) bad()
      const first = firstItem.word
      const cue: Cue = { text: items.map(item => item.word.word).join(''), start: first.start, end: lastItem.word.end,
        ...(Object.hasOwn(first, 'layers') ? { layers: first.layers } : {}),
        display: { sourceIndices: items.map(item => item.sourceIndex), text: items.map(item => item.unit.text).join('') } }
      if (Object.hasOwn(cue, 'layers')) {
        if (cue.display.sourceIndices.length !== 1 || !Array.isArray(firstItem.unit.layers)) bad()
        cue.display.layers = firstItem.unit.layers
      }
      expected.push(cue)
    }
  }
  if (position !== sourceIndices.length) bad()
  if (input.content?.subtitleCues?.length) {
    const pages: Cue[] = []
    for (const cue of expected) {
      const raw = Array.from(cue.text), visible = Array.from(cue.display.text)
      const basis = raw.length >= visible.length ? raw : visible
      const pieces = cue.layers === undefined && basis.length > capacity
        ? subtitlePieces(basis, basis.map((_, i) => Number(i > 0 && punctuation.has(basis[i - 1] ?? bad()))), capacity)
        : [[0, basis.length]]
      for (const [a, b] of pieces as [number, number][]) pages.push({ ...cue,
        text: raw.slice(Math.floor(raw.length * a / basis.length), Math.floor(raw.length * b / basis.length)).join(''),
        start: a === 0 ? cue.start : cue.start + (cue.end - cue.start) * a / basis.length,
        end: b === basis.length ? cue.end : cue.start + (cue.end - cue.start) * b / basis.length,
        display: { ...cue.display, text: visible.slice(Math.floor(visible.length * a / basis.length), Math.floor(visible.length * b / basis.length)).join('') } })
    }
    expected.splice(0, expected.length, ...pages)
  }
  if (input.snapshot.cueEdits?.length) {
    const words = documents.flatMap(doc => doc.words as { word:string;start:number;end:number }[])
    const revised = projectSubtitleCueEdits(expected, words, sourceIndices, input.snapshot.cueEdits, Math.min(12,style.maxCharsPerLine))
    expected.splice(0, expected.length, ...revised)
  }
  if (!style.enabled) expected.length = 0
  if (cues.length !== expected.length || measurements.length !== expected.length) bad()
  const pixels = (row: unknown, text: string, effective = style): PixelBounds | null => {
    if (!object(row) || row.enabled !== style.enabled || !Number.isSafeInteger(row.width) || !Number.isSafeInteger(row.height)
      || (row.width as number) < 160 || (row.height as number) < 120 || (row.width as number) > 4096 || (row.height as number) > 4096
      || !Array.isArray(row.lines) || row.lines.some(line => typeof line !== 'string') || !Array.isArray(row.warnings)) bad()
    if (!text.trim()) {
      if (row.bbox !== null || row.font !== null || row.lines.length || !row.warnings.includes('EMPTY_SUBTITLE_DISPLAY')) bad()
      return null
    }
    const lines = row.lines as string[]
    let index = 0
    for (const paragraph of text.split('\n')) {
      if (!paragraph) {if (lines[index++] !== '') bad(); continue}
      let joined = ''
      do {
        const line = lines[index++]
        if (!line) bad()
        joined += line
      } while (joined.length < paragraph.length && paragraph.startsWith(joined))
      if (joined !== paragraph) bad()
    }
    const maxLines = effective.overflow === 'fit-font' ? Math.max(effective.maxLines, text.split('\n').length) : effective.maxLines
    if (index !== lines.length || lines.length > Math.min(8, maxLines)) bad()
    const fonts = input.snapshot.fonts.filter(font => font.fontId === style.fontId)
    if (fonts.length !== 1 || canonicalJson(row.font) !== canonicalJson(fonts[0])) bad()
    const box = row.bbox
    if (!isIntegerBounds(box)
      || box[0] < 0 || box[1] < 0 || box[2] > (row.width as number) || box[3] > (row.height as number)
      || box[0] >= box[2] || box[1] >= box[3]) bad()
    return box
  }
  for (const [index, expectedCue] of expected.entries()) {
    const cue: unknown = cues[index], row: unknown = measurements[index]
    if (!object(cue) || canonicalJson({ text:cue.text,start:cue.start,end:cue.end,
      ...(Object.hasOwn(cue,'layers')?{ layers:cue.layers }:{}),display:cue.display }) !== canonicalJson(expectedCue)
      || !object(row) || row.cue !== index + 1 || row.start !== expectedCue.start || row.end !== expectedCue.end
      || row.durationSeconds !== expectedCue.end - expectedCue.start || row.charCount !== Array.from(expectedCue.display.text).length) bad()
    if (expectedCue.layers === undefined) {
      if (Object.hasOwn(row,'layers')) bad()
      pixels(row, expectedCue.display.text)
    } else {
      const raw = expectedCue.layers, visible = expectedCue.display.layers
      if (!Array.isArray(raw) || !Array.isArray(visible) || !Array.isArray(row.layers)
        || raw.length !== visible.length || raw.length !== row.layers.length) bad()
      const lines: string[] = []
      const boxes: PixelBounds[] = []
      for (const [i, layer] of (raw as unknown[]).entries()) {
        const projected = (visible as unknown[])[i], measured: unknown = row.layers[i]
        if (!object(layer) || !object(projected) || !object(measured) || measured.trackId !== layer.trackId
          || projected.trackId !== layer.trackId || measured.text !== projected.text || typeof projected.text !== 'string'
          || canonicalJson(measured.layout) !== canonicalJson(layer.layout)) bad()
        if(!object(layer.layout)||measured.width!==row.width||measured.height!==row.height)bad()
        const bounds = pixels(measured, projected.text, { ...style, ...layer.layout })
        if (bounds) boxes.push(bounds)
        lines.push(...measured.lines as string[])
      }
      const bounds=boxes.length?[
        Math.min(...boxes.map(box=>box[0])),
        Math.min(...boxes.map(box=>box[1])),
        Math.max(...boxes.map(box=>box[2])),
        Math.max(...boxes.map(box=>box[3])),
      ]:null
      if(row.enabled!==style.enabled||canonicalJson(row.bbox)!==canonicalJson(bounds)||canonicalJson(row.lines)!==canonicalJson(lines))bad()
    }
  }
}
function verifyCoverMeasurement(row: Record<string, unknown>, input: Pick<RendererInput, 'snapshot'> & Partial<Pick<RendererInput, 'content'>>, target: Target): void {
  const finiteCoordinate = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
  const style = getStyle(input.snapshot.styles, target) as import('./types.ts').CoverStyle
  if (canonicalJson(row.canvas) !== canonicalJson(style.canvas) || !Array.isArray(row.text)) fail('INVALID_RENDER_FACTS')
  if(input.content?.editedCover){
    const edited=input.content.editedCover
    if(canonicalJson(row.editedCover)!==canonicalJson(edited)||row.text.length!==0||!Array.isArray(row.boxes)||row.boxes.length!==0)fail('INVALID_RENDER_FACTS')
    return
  }
  const { width, height } = style.canvas
  const roles = ['title', ...(style.subtitle.enabled ? ['subtitle'] : [])]
  if (row.text.some(record => !object(record) || !roles.includes(String(record.role)))) fail('INVALID_RENDER_FACTS')
  for (const role of roles) {
    const spec = role === 'title' ? style.title : style.subtitle
    const records = row.text.filter(record => object(record) && record.role === role) as Record<string, unknown>[]
    const text = role === 'title' ? input.content?.title : input.content?.subtitle
    const font = input.snapshot.fonts.find(font => font.fontId === spec.fontId)
    if (!font || typeof text !== 'string' || !text.trim() || /[\u0000\r]/u.test(text)) fail('INVALID_RENDER_FACTS')
    const lines = text.split('\n')
    if (lines.length > 8) fail('INVALID_RENDER_FACTS')
    const maxLines = spec.sizeMode === 'classic-fit' ? Math.min(8, Math.max(spec.maxLines, lines.length)) : spec.maxLines
    const [firstRecord] = records
    if (!firstRecord || records.length > maxLines
      || (style.overflow === 'wrap' ? records.map(record => record.text).join('') !== lines.join('')
        : records.length !== lines.length || records.some((record, index) => record.text !== lines[index]))) fail('INVALID_RENDER_FACTS')
    for (const [index, record] of records.entries()) {
      const box = record.visibleBbox
      if (record.lineIndex !== index || record.fontId !== spec.fontId
        || record.fontFamily !== font.family || record.fontStyle !== font.style
        || record.requestedFontSize !== spec.fontSizePx || record.sizeMode !== spec.sizeMode
        || !Number.isSafeInteger(record.fontSize) || !finiteRange(record.fontSize, 1, 4096)
        || spec.sizeMode === 'manual' && (style.overflow === 'fit-font'
          ? record.fontSize > Math.round(spec.fontSizePx) : record.fontSize !== Math.round(spec.fontSizePx))
        || record.fontSize !== firstRecord.fontSize
        || record.requestedOutlineWidth !== (spec.stroke.enabled ? spec.stroke.widthPx : 0)
        || record.outlineRadius !== Math.round(spec.stroke.enabled ? spec.stroke.widthPx : 0)
        || typeof record.text !== 'string') fail('INVALID_RENDER_FACTS')
      if (box === null && !record.text.trim()) continue
      if (!Array.isArray(box) || box.length !== 4) fail('INVALID_RENDER_FACTS')
      const coordinates: readonly unknown[] = box
      const [left, top, right, bottom] = coordinates
      if (!finiteCoordinate(left) || !finiteCoordinate(top) || !finiteCoordinate(right) || !finiteCoordinate(bottom)) fail('INVALID_RENDER_FACTS')
      if (left < width * style.safeInset || top < height * style.safeInset
        || right > width * (1 - style.safeInset) || bottom > height * (1 - style.safeInset)
        || left >= right || top >= bottom || right - left > width * Math.min(style.textMaxWidth, 1 - 2 * style.safeInset)) fail('COVER_TEXT_QUALITY_FAILED')
    }
  }
}

/** Keep only named measurements attached to an actual verified result artifact. */
function renderFacts(
  result: RendererResult,
  input: RendererInput,
  artifacts: Artifact[],
  requestDigest: string,
  asr?: AsrReviewEvidence,
): RenderFacts {
  const measurements: RenderFacts['measurements'] = {}, warnings: RenderWarning[] = []
  if (input.mode === 'final') {
    if (!result.evidence || !object(result.measurements)) fail('RENDER_EVIDENCE_REQUIRED')
    boundedJson({ measurements: result.measurements, warnings: result.warnings })
    measurements.renderer = clone(result.measurements)
  }
  const measuredTarget = (value: unknown): Target => {
    if (!object(value)) fail('INVALID_RENDER_FACTS')
    const target = input.snapshot.targets.find(item => canonicalJson(item) === canonicalJson(value))
    if (!target || !artifacts.some(artifact => target.kind === 'cover'
      ? artifact.kind === 'cover' && artifact.platform === target.platform && artifact.orientation === target.orientation
      : target.kind === 'editing' ? editedArtifact(artifact)
        : target.kind === 'subtitle' && artifact.kind === 'video' && artifact.role !== 'edited-master')) fail('INVALID_RENDER_FACTS')
    return clone(target)
  }
  const observed: unknown = result.measurements
  const observedTargets = observed && typeof observed === 'object' && 'targets' in observed ? observed.targets : undefined
  if (observedTargets !== undefined) {
    if (!Array.isArray(observedTargets) || observedTargets.length > 10) fail('INVALID_RENDER_FACTS')
    const seen = new Set<string>()
    measurements.targets = observedTargets.map((value) => {
      if (!object(value) || !object(value.canvas)) fail('INVALID_RENDER_FACTS')
      const target = measuredTarget(value.target), { width, height } = value.canvas
      if (!finiteRange(width, 160, 4096) || !Number.isSafeInteger(width) || !finiteRange(height, 120, 4096)
        || !Number.isSafeInteger(height) || width * height > 16_777_216) fail('INVALID_RENDER_FACTS')
      if (target.kind === 'subtitle' && target.ratio) {
        const [rw, rh] = target.ratio.split(':').map(Number)
        if (rh === undefined || rw === undefined || width * rh !== height * rw) fail('INVALID_RENDER_FACTS')
      }
      const matching = artifacts.some(artifact => artifact.width === width && artifact.height === height && (target.kind === 'cover'
        ? artifact.kind === 'cover' && artifact.platform === target.platform && artifact.orientation === target.orientation
        : target.kind === 'editing' ? editedArtifact(artifact)
          : artifact.kind === 'video' && artifact.role !== 'edited-master'))
      const key = canonicalJson(target)
      if (!matching || seen.has(key)) fail('INVALID_RENDER_FACTS')
      seen.add(key)
      return { target, canvas: { width, height } }
    })
  }
  if (result.editing) {
    const measuredDuration = (side: { durationSeconds: number } | undefined) => side?.durationSeconds
    const before = measuredDuration(result.editing.before)
    const after = measuredDuration(result.editing.after)
    const pause = result.editing.pauseReducedSeconds
    if (!artifacts.some(artifact => editedArtifact(artifact))
      || !finiteRange(before, 0, Number.MAX_SAFE_INTEGER) || before === 0
      || !finiteRange(after, 0, Number.MAX_SAFE_INTEGER) || after === 0
      || pause !== undefined && !finiteRange(pause, 0, before)) fail('INVALID_RENDER_FACTS')
    measurements.editing = {
      beforeDurationSeconds: before,
      afterDurationSeconds: after,
      ...(pause === undefined ? {} : { pauseReducedSeconds: pause }),
    }
  }
  const knownWarnings: RenderWarning['code'][] = ['ASR_ACCURACY_UNVERIFIED', 'BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16',
    'PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED', 'SYNTHETIC_PREVIEW_NOT_ASR', 'LOW_OR_MISSING_WORD_CONFIDENCE']
  if (!Array.isArray(result.warnings) || result.warnings.length > 1000) fail('INVALID_RENDER_FACTS')
  const verifiedQc = result.editing?.qc
  const technicalWarnings = artifactsHaveSingleFinal(artifacts) && object(verifiedQc) && Array.isArray(verifiedQc.warnings)
    ? verifiedQc.warnings
    : []
  for (const raw of [...result.warnings, ...technicalWarnings]) {
    if (typeof raw !== 'string' || raw.length > 4096) fail('INVALID_RENDER_FACTS')
    let warning: RenderWarning
    if (knownWarnings.includes(raw as RenderWarning['code'])) warning = { code: raw as RenderWarning['code'] }
    else if (Object.hasOwn(technicalWarningMessages, raw)) {
      const qc = result.editing?.qc
      if (!artifactsHaveSingleFinal(artifacts) || !object(qc) || !Array.isArray(qc.warnings) || !qc.warnings.includes(raw)) fail('INVALID_RENDER_FACTS')
      const code = raw as keyof typeof technicalWarningMessages
      warning = { code, message: technicalWarningMessages[code] }
    } else {
      let value: unknown
      try { value = JSON.parse(raw) } catch { continue }
      if (!object(value) || value.code !== 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD') continue
      if (Object.keys(value).some(key => !['code', 'target'].includes(key))) fail('INVALID_RENDER_FACTS')
      const target = measuredTarget(value.target)
      if (target.kind !== 'cover' || target.orientation !== 'horizontal' || !['wechat_channels', 'kuaishou'].includes(target.platform)) fail('INVALID_RENDER_FACTS')
      warning = { code: 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD', target }
    }
    if (!warnings.some(item => canonicalJson(item) === canonicalJson(warning))) warnings.push(warning)
  }
  // Called only after verifyResult and the persisted snapshot comparison succeed.
  const checks: RenderFacts['checks'] = ['RENDER_BINDING_VERIFIED', 'INPUT_FILES_VERIFIED', 'RENDER_REQUEST_FILE_VERIFIED', 'ARTIFACT_FILES_VERIFIED']
  if (artifacts.some(artifact => artifact.kind === 'preview')) checks.push('PREVIEW_PARENTS_VERIFIED')
  checks.push('SNAPSHOT_FILE_VERIFIED')
  return { schemaVersion: 1, stage: 'LOCAL_RENDER_COMPLETED', requestDigest, requestFileSha256: result.requestFileSha256,
    checks, measurements, warnings, ...(asr ? { asr: clone(asr) } : {}), ...(result.evidence ? { rendererResult: { ...result.evidence, path: 'render-result.json' }, rendererWarnings: clone(result.warnings) } : {}) }
}

/** This code is produced by the current local renderer's whole-frame range check. */
function durationFailure(error: unknown, editing: RendererEditing | undefined): DurationFailureDetails | undefined {
  const value = error as { code?: unknown; details?: unknown } | null
  const range = editing?.targetDuration, details = value?.details
  if (value?.code !== 'DURATION_UNACHIEVABLE' || range?.mode !== 'range' || !object(details)
    || details.reason !== 'No whole-frame duration is inside the requested range using only safe quiet-span cuts.'
    || Object.keys(details).some(key => !['achievableMinSeconds', 'achievableMaxSeconds', 'requestedMinSeconds', 'requestedMaxSeconds', 'frameDurationSeconds', 'reason', 'mediaStages', 'renderFailure'].includes(key))) return
  const { achievableMinSeconds, achievableMaxSeconds, requestedMinSeconds, requestedMaxSeconds, frameDurationSeconds } = details
  if (!finiteRange(achievableMinSeconds, 0, Number.MAX_SAFE_INTEGER) || !finiteRange(
    achievableMaxSeconds,
    achievableMinSeconds,
    Number.MAX_SAFE_INTEGER,
  )
    || !finiteRange(requestedMinSeconds, .05, Number.MAX_SAFE_INTEGER) || !finiteRange(
    requestedMaxSeconds,
    requestedMinSeconds,
    Number.MAX_SAFE_INTEGER,
  )
    || !finiteRange(
      frameDurationSeconds,
      1 / (120 * (editing?.speed ?? 1)),
      1 / (editing?.speed ?? 1),
    ) || requestedMinSeconds !== range.minSeconds || requestedMaxSeconds !== range.maxSeconds) return
  return { achievableMinSeconds, achievableMaxSeconds, requestedMinSeconds, requestedMaxSeconds, frameDurationSeconds }
}

/** The same engine serves Remote and model tools; callers cannot select an owner or store path. */
export class VideoSettingsEngine {
  readonly store: VideoSettingsStore
  private readonly bootId = randomUUID()
  private readonly operations = new Set<Promise<unknown>>()
  private readonly controller = new AbortController()
  private readonly selectionInputRejections = new WeakSet<Error>()
  private readonly preMediaRejections = new WeakMap<Error, { revision: number; inputDigest: string; inputRevision: string }>()
  private readonly asrOperations = new Map<string, { controller: AbortController; operation: Promise<Payload> }>()
  constructor(readonly bindings: VideoSettingsBindings) { this.store = new VideoSettingsStore(bindings.root) }
  async close(): Promise<void> { this.controller.abort(); await Promise.allSettled([...this.operations]) }
  private identity(generation = false): Identity {
    const captured = generation && this.bindings.captureGenerationOwner
      ? this.bindings.captureGenerationOwner()
      : this.bindings.captureOwner()
    const ownerKey = styleSha256(captured.accountOwner)
    const ownerEpoch = captured.ownerEpoch ?? sha(`${this.bootId}:${ownerKey}:${captured.generation}`)
    const check = (): void => { this.controller.signal.throwIfAborted(); captured.assertCurrent() }
    check(); return { captured, ownerKey, ownerEpoch, check, generation }
  }
  /** Capture one trusted queue-policy revision through the existing scoped member authority. */
  captureGenerationQueuePolicy(scope: { ownerKey: string }, control: { signal?: AbortSignal; assertCurrent(): void }): Promise<{
    configured: number
    verifiedLimit: null
    check(): void
    assertCurrent(): Promise<void>
  }> {
    const operation = this.captureGenerationQueuePolicyInternal(scope, control)
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  private async captureGenerationQueuePolicyInternal(
    scope: { ownerKey: string } | null | undefined,
    control: { signal?: AbortSignal; assertCurrent(): unknown },
  ): Promise<{
    configured: number
    verifiedLimit: null
    check(): void
    assertCurrent(): Promise<void>
  }> {
    const id = this.identity(true)
    const current = (): void => {
      id.check(); control.signal?.throwIfAborted()
      if (scope?.ownerKey !== id.ownerKey || typeof control.assertCurrent !== 'function') fail('MEMBER_CHANGED')
      const result = control.assertCurrent()
      if (result !== undefined) {
        if (result && typeof (result as PromiseLike<unknown>).then === 'function') void Promise.resolve(result).catch(() => {})
        fail('MEMBER_CHANGED')
      }
    }
    current()
    const authority = await this.store.captureAuthority(id.ownerKey, current, undefined, {})
    current(); authority.retainDependency(canonicalJson(['generationConcurrency']))
    const check = (): void => { current(); authority.check() }
    const state = await this.store.read(id.ownerKey, check); check()
    const policy = memberGenerationConcurrency(state)
    return { configured: policy.maxConcurrent, verifiedLimit: null, check, assertCurrent: async () => {
      check()
      const fresh = await this.store.read(id.ownerKey, check); check()
      if (memberGenerationConcurrency(fresh).revision !== policy.revision) fail('GENERATION_CONCURRENCY_CONFLICT')
    } }
  }
  /** Fresh private Host read; a member preference is not a verified provider quota. */
  readGenerationConcurrency(): Promise<{ configured: number; verifiedLimit: null }> {
    const operation = this.readGenerationConcurrencyInternal()
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  private async readGenerationConcurrencyInternal(): Promise<{ configured: number; verifiedLimit: null }> {
    const id = this.identity(true)
    const state = await this.store.read(id.ownerKey, id.check)
    id.check()
    return { configured: memberGenerationConcurrency(state).maxConcurrent, verifiedLimit: null }
  }
  private owned(id: Identity, sessionId: string, includeTaskContext = true): OwnedSession {
    id.check()
    const session = id.readOnlySource?.sessionId === sessionId
      ? id.readOnlySource.session()
      : this.bindings.session(sessionId, includeTaskContext)
    if (!session || session.id !== sessionId || canonicalJson(session.accountOwner) !== canonicalJson(id.captured.accountOwner) || !isAbsolute(session.cwd)) fail('TASK_NOT_OWNED')
    return session
  }
  private draft(state: VideoSettingsState, ref: DraftRef, caller?: Caller, id?: Identity): Draft {
    exact(ref, ['draftId', 'version'])
    const draft = state.drafts[ref.draftId]
    if (!draft || !Number.isSafeInteger(ref.version)) fail('DRAFT_NOT_FOUND')
    if (caller && !state.draftGrants?.[caller.sessionId]?.includes(draft.draftId)) fail('DRAFT_NOT_OWNED')
    if (draft.version !== ref.version) throw new Rejected('DRAFT_CONFLICT', clone(draft))
    id?.retainDependency?.(canonicalJson(['draft', ref.draftId]))
    if (caller) id?.retainDependency?.(canonicalJson(['draftGrant', caller.sessionId, ref.draftId]))
    return draft
  }
  private grant(state: VideoSettingsState, sessionId: string, draftId: string): void {
    const ids = (state.draftGrants ??= {})[sessionId] ??= []
    if (!ids.includes(draftId)) ids.push(draftId)
  }
  private currentTask(state: VideoSettingsState, id: Identity, session: OwnedSession): TaskRef | null {
    const validate = (task: TaskRef | null): TaskRef | null => {
      if (!task) return null
      checkTask(task)
      if (task.sessionId !== session.id) fail('TASK_NOT_OWNED')
      // Issuance cwd is historical metadata; each execution pins the current owned session cwd.
      const issued = state.tasks[taskKey(task)]?.issued
      if (issued) {
        if (task.taskId !== `local-${sha(JSON.stringify([id.ownerKey, session.id, issued.callId])).slice(0, 24)}`) fail('TASK_BINDING_CONFLICT')
      }
      return clone(task)
    }
    const task = validate(session.currentTask), current = task ? state.tasks[taskKey(task)] : undefined
    if (task && (session.currentTaskFallback === undefined || current?.issued || current?.createdDefaults
      || current?.adoptedDefaults || current?.versions.length)) return task
    const issued = Object.values(state.tasks).filter(item => item.task.sessionId === session.id && item.issued)
    if (issued.length > 1) fail('TASK_BINDING_CONFLICT')
    const local = validate(issued[0]?.task ?? null)
    return task && session.currentTaskFallback !== undefined ? validate(session.currentTaskFallback ?? local) : task ?? local
  }
  private async task(state: VideoSettingsState, id: Identity, task: TaskRef, caller?: Caller): Promise<TaskState> {
    checkTask(task)
    const session = this.owned(id, task.sessionId)
    if (caller && caller.sessionId !== task.sessionId) fail('TASK_NOT_OWNED')
    const existing = state.tasks[taskKey(task)]
    if (!existing && !caller && this.currentTask(state, id, session)?.taskId !== task.taskId) fail('TASK_NOT_OWNED')
    if (existing?.issued) {
      if (task.taskId !== `local-${sha(JSON.stringify([id.ownerKey, session.id, existing.issued.callId])).slice(0, 24)}`) fail('TASK_BINDING_CONFLICT')
    }
    if (existing) return existing
    if (!this.bindings.taskHistory) fail('TASK_HISTORY_UNAVAILABLE')
    const history: unknown = await this.bindings.taskHistory(task, id.captured, caller); id.check()
    if (typeof history !== 'object' || history === null || !('exists' in history) || typeof history.exists !== 'boolean') fail('TASK_HISTORY_UNAVAILABLE')
    return state.tasks[taskKey(task)] = { task: clone(task), overrides: {}, versions: [],
      ...(history.exists ? {} : { createdDefaults: memberDefaults(state) }) }
  }
  /** Resolve proven task inputs without backfilling a historical creation baseline. */
  private async taskStyles(task: TaskState, id: Identity, caller?: Caller, version?: number, targets: Target[] = [], initialize?: { styles: Styles; revision: string }, source?: Source): Promise<{ styles: Styles; revision: string; source: 'creation' | 'execution' | 'adoption' }> {
    if (version === undefined && task.createdDefaults) return { ...clone(task.createdDefaults), source: 'creation' }
    if (version === undefined && task.adoptedDefaults) return { styles: clone(task.adoptedDefaults.styles), revision: task.adoptedDefaults.revision, source: 'adoption' }
    const entry = version === undefined ? task.versions.at(-1) : task.versions.find(item => item.version === version)
    if (entry) {
      const snapshot = await this.store.readSnapshot(id.ownerKey, id.check, entry, task.task); id.check()
      if (snapshot) return { styles: frozenStyles(snapshot.styles, targets), revision: snapshot.defaultsRevision, source: 'execution' }
    }
    if (this.bindings.taskHistory) {
      const history = await this.bindings.taskHistory(task.task, id.captured, caller, version); id.check()
      const exists = typeof history.exists === 'boolean' && history.exists
      if (exists && history.frozen) {
        const styles = validateStyles(history.frozen.styles)
        if (!Number.isSafeInteger(history.frozen.version) || history.frozen.version < 1 || history.frozen.revision !== styleSha256(styles) || version !== undefined && history.frozen.version !== version) fail('SNAPSHOT_CHANGED')
        return { styles: frozenStyles(styles, targets), revision: history.frozen.revision, source: 'execution' }
      }
      // A bound generated source has no editing snapshot. Its original task's
      // creation settings remain prospective; never substitute today's defaults.
      if (version !== undefined && task.versions.length === 0
        && exists && history.generatedSource?.version === version
        && source && 'sha256' in source && /^[a-f0-9]{64}$/.test(source.sha256)
        && history.generatedSource.sha256 === source.sha256) {
        // A generated work never executed a local edit, so this task has no creation
        // baseline yet. Record the prospective creation settings once the Host proved
        // this source is the task's generated video. No stored preference, snapshot,
        // preparation or work version is rewritten.
        if (!task.createdDefaults) {
          if (!initialize) fail('TASK_BASELINE_MIGRATION_REQUIRED')
          task.createdDefaults = { ...clone(initialize) }
        }
        const baseline = clone(task.createdDefaults)
        if (styleSha256(validateStyles(baseline.styles)) !== baseline.revision) fail('SNAPSHOT_CHANGED')
        return { ...baseline, source: 'creation' }
      }
      const unexecuted = version === undefined && task.versions.length === 0 && history.canInitializeDefaults === true
      const completed = history.canAdoptDefaults === true && task.versions.every(item => item.status === 'RENDERED')
      if (initialize && !targets.some(target => target.kind === 'generation') && (unexecuted || completed)) {
        const baseline = task.adoptedDefaults ?? initialize
        let styles = validateStyles(baseline.styles)
        if (styleSha256(styles) !== baseline.revision) fail('SNAPSHOT_CHANGED')
        styles = setStyle(styles, { kind: 'editing' }, getStyle(styles, { kind: 'editing' }))
        const revision = styleSha256(styles)
        task.adoptedDefaults ??= { styles: clone(styles), revision, adoptedAt: Date.now() }
        return { styles, revision, source: 'adoption' }
      }
    }
    fail('TASK_BASELINE_MIGRATION_REQUIRED')
  }
  /** Host-only read of existing member drafts; never an invocation or snapshot rewrite. */
  async readGenerationPlanImpact(configId: string, captured: { accountOwner: unknown; assertCurrent(): void }): Promise<{ state: 'complete'; count: number; items: { draftId: string; name: string; reason: string; locator: { section: string; draftId: string } }[]; scope: string }> {
    const hasCurrentCheck = (owner: { assertCurrent(): void } | undefined): boolean => typeof owner?.assertCurrent === 'function'
    if (!safeText(configId) || !hasCurrentCheck(captured)) fail('PLAN_IMPACT_UNAVAILABLE')
    captured.assertCurrent()
    const id = this.identity()
    const check = (): void => {
      captured.assertCurrent(); id.check()
      if (canonicalJson(captured.accountOwner) !== canonicalJson(id.captured.accountOwner)) fail('MEMBER_CHANGED')
    }
    check()
    const state = await this.store.read(id.ownerKey, check)
    check()
    const items = Object.values(state.drafts).filter(draft => draft.target.kind === 'generation' && (draft.style as GenerationPlan).provider?.configId === configId)
      .map(draft => ({ draftId: draft.draftId, name: '生成方案 ' + draft.draftId.slice(0, 8), reason: 'CREDENTIAL_CHANGE_REQUIRES_RECHECK', locator: { section: 'video-generation', draftId: draft.draftId } }))
    return { state: 'complete', count: items.length, items, scope: 'current-member-generation-drafts' }
  }
  private fontSelection(style: Draft['style']): string {
    if ('fontId' in style) return canonicalJson([style.enabled, style.fontId])
    if ('title' in style) return canonicalJson([style.title.fontId, style.subtitle.enabled, style.subtitle.fontId])
    return ''
  }
  private async verifyDraftFonts(styles: Styles, target: Target, signal: AbortSignal): Promise<void> {
    const catalog = await (this.bindings.fontCatalog?.({ signal }) ?? this.bindings.capabilities({ signal }))
    await this.fonts(styles, [target], catalog)
  }
  private async fonts(styles: Styles, targets: Target[], caps: Pick<RendererCapabilities,'fonts'>): Promise<FontPin[]> {
    const ids = new Set<string>()
    for (const target of targets) {
      if (target.kind === 'editing' || target.kind === 'generation') continue
      const style = getStyle(styles, target)
      if ('fontId' in style) { if (style.enabled) ids.add(style.fontId) }
      else if ('title' in style) { ids.add(style.title.fontId); if (style.subtitle.enabled) ids.add(style.subtitle.fontId) }
    }
    const pins: FontPin[] = []
    for (const fontId of ids) {
      const font = resolvedFontCatalog(caps.fonts).find(item => item.fontId === fontId)
      if (!font || (typeof font.available === 'boolean' && !font.available)) fail('FONT_UNAVAILABLE')
      await pinnedFile(font)
      const { path, sha256, faceIndex, family, style } = font
      pins.push({ fontId, path, sha256, faceIndex, family, style })
    }
    return pins
  }
  private async resolveDefaultFontFallback(
    request:RenderRequest,
    selected:RenderSelection,
    caps:RendererCapabilities,
    id:Identity,
    signal:AbortSignal,
  ):Promise<void> {
    if(!this.bindings.fontCoverage||request.draftRefs?.length||request.redoOfVersion!==undefined)return
    const state=await this.store.read(id.ownerKey,id.check),task=state.tasks[taskKey(request.task)]
    const targets=request.targets.filter(target=>target.kind==='subtitle'||target.kind==='cover')
    if(targets.some(target=>Object.hasOwn(task?.overrides??{},targetKey(target))))return
    // The creation snapshot lists default font targets the member never selected.
    const unselected=task?.createdDefaults?.unselectedFontTargets
    if(!unselected||targets.some(target=>!unselected.includes(targetKey(target))))return
    const defaults=new Set(['classic-subtitle','classic-cover-title','classic-cover-subtitle'])
    const eligible=selected.fonts.filter(font=>defaults.has(font.fontId))
    if(!eligible.length)return
    const check=async()=>{id.check();signal.throwIfAborted();await pinnedFile(selected.source,true);id.check()}
    const text=[selected.content.title,selected.content.subtitle,selected.content.subtitleText].filter((value):value is string=>typeof value==='string')
    for(const cue of selected.content.subtitleCues??[]){text.push(cue.text);for(const layer of cue.layers??[])text.push(layer.text)}
    if(selected.content.transcripts?.length){
      if(!selected.content.wav)return
      const read=async(path:string)=>readFile(path,{ flag:readFlags })
      const transcript=await this.readTranscriptWords(selected.content.transcripts,selected.content.wav,read,check)
      text.push(...transcript.words.map(word=>word.text))
    }
    const glyphs=[...new Set(text.join(''))].join('')
    if(!glyphs||Array.from(glyphs).length>10000)return
    const coverage=async(fonts:FontPin[])=>{
      await check();const rows=await this.bindings.fontCoverage?.(fonts,glyphs,{ signal,assertCurrent:check });await check()
      if (!Array.isArray(rows) || rows.length !== fonts.length || rows.some((row: (typeof rows)[number] | undefined, i) => {
        const font = fonts[i]
        return !row || !font || row.fontId !== font.fontId || row.sha256 !== font.sha256 || row.faceIndex !== font.faceIndex
          || !['SUPPORTED','MISSING','UNAVAILABLE'].includes(row.state)
      })) fail('FONT_COVERAGE_UNAVAILABLE')
      return rows
    }
    let missing:string[],replacement:FontPin|undefined
    try{
      missing=(await coverage(eligible)).filter(row=>row.state==='MISSING').map(row=>row.fontId)
      if(!missing.length)return
      const candidates=caps.fonts.filter(font=>(typeof font.available !== 'boolean' || font.available)&&!missing.includes(font.fontId)&&!font.family.toLowerCase().includes('lastresort'))
        .sort((a,b)=>Number(b.chineseRecommended===true)-Number(a.chineseRecommended===true)).slice(0,128)
        .map(({ fontId,path,sha256,faceIndex,family,style })=>({ fontId,path,sha256,faceIndex,family,style }))
      const supported=(await coverage(candidates)).find(row=>row.state==='SUPPORTED')
      replacement=candidates.find(font=>font.fontId===supported?.fontId)
    }catch(error){if(error instanceof Error&&'code'in error&&error.code==='FONT_COVERAGE_UNAVAILABLE')return;throw error}
    if(!replacement)return
    let styles=clone(selected.styles)
    for(const target of targets){
      const style=getStyle(styles,target)
      if('fontId'in style){if(missing.includes(style.fontId))style.fontId=replacement.fontId}
      else if('title'in style){for(const part of [style.title,style.subtitle])if(missing.includes(part.fontId))part.fontId=replacement.fontId}
      styles=setStyle(styles,target,style)
    }
    const fonts=await this.fonts(styles,targets,caps);await check()
    selected.styles=styles;selected.fonts=fonts
    selected.fontFallbacks=missing.map(originalFontId=>({ originalFontId,replacementFontId:replacement.fontId,reason:'MISSING_GLYPHS',sha256:replacement.sha256 }))
  }
  /** Validate JSON at both wire and tool boundaries, then preserve one captured member across every await. */
  call(
    request: VideoSettingsRequest | null | undefined,
    caller?: Caller,
    signal?: AbortSignal,
    restoreCoverFrameAdmission: boolean = false,
  ): Promise<VideoSettingsResponse> {
    const action = object(request) && typeof request.action === 'string' ? request.action : 'unknown'
    const traceId = object(request) && 'traceId' in request ? request.traceId : undefined
    const operation = profileVideoRequest('video-settings.' + action, () => this.perform(request, caller, signal, restoreCoverFrameAdmission), traceId)
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  /**
  * Host-only Ark preparation reads the selected text and material bytes. No provider task is created.
  * Host adapter operation with explicit owner and input authority.
  * @param input - exact adapter input
  * @param caller - originating session or call identity
  * @param control - cancellation and current-owner checks
  * @returns - Promise<JsonValue>
  */
  prepareGeneration(
    input: GenerationPreparationRequest | NamedGenerationPreparation,
    caller: Caller,
    control: { readHuman: () => unknown; signal?: AbortSignal; rightsRoot?: string },
  ): Promise<JsonValue> {
    const isNamedInput = (value: typeof input | null | undefined): value is NamedGenerationPreparation =>
      !!value && 'selection' in value
    const operation = isNamedInput(input)
      ? this.prepareNamedGeneration(input, caller, control)
      : this.prepareGenerationInternal(input, caller, control)
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  private captureGenerationSource(
    id: Identity,
    caller: Caller,
    control: { readHuman: () => unknown; signal?: AbortSignal },
    checkRights?: () => void,
  ) {
    const signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal
    const human = canonicalJson(control.readHuman())
    const check = (): void => {
      id.check(); signal.throwIfAborted()
      this.owned(id, caller.sessionId)
      checkRights?.()
      if (canonicalJson(control.readHuman()) !== human) fail('HUMAN_SOURCE_CHANGED')
    }
    check()
    return { signal, check, human }
  }
  private async prepareNamedGeneration(
    input: NamedGenerationPreparation,
    caller: Caller | undefined,
    control: { readHuman: () => unknown; signal?: AbortSignal; rightsRoot?: string },
  ): Promise<JsonValue> {
    exact(input, ['selection', 'task', 'operationId', 'topic', 'cover', 'platformCopy', 'basePromptPath', 'dialoguePath']); checkTask(input.task)
    if (!this.bindings.resolveGenerationSelection || !caller || caller.sessionId !== input.task.sessionId || !safeText(input.operationId)
      || typeof control.readHuman !== 'function') fail('INVALID_REQUEST')
    const id = this.identity(true)
    this.owned(id, caller.sessionId)
    const { signal, check } = this.captureGenerationSource(id, caller, control)
    const defaultsState = await this.store.read(id.ownerKey, check); check()
    const defaults = clone(getStyle(memberDefaults(defaultsState).styles, { kind: 'generation' })) as GenerationPlan
    const selected = await this.bindings.resolveGenerationSelection(
      clone(input.selection),
      { captured: id.captured, sessionId: caller.sessionId, signal, defaults, readHuman: control.readHuman },
    ); check(); selected.check()
    const current = async (): Promise<void> => { check(); await selected.assertCurrent(); check() }
    await current()
    const draftId = 'generation-' + sha(canonicalJson([caller.sessionId, input.operationId])).slice(0, 32)
    const draft = await this.store.update(id.ownerKey, () => { check(); selected.check() }, async (state) => {
      const existing = state.drafts[draftId]
      if (existing) {
        this.draft(state, { draftId, version: 1 }, caller)
        if (existing.target.kind !== 'generation' || existing.scope !== 'task' || canonicalJson(existing.task) !== canonicalJson(input.task)
          || canonicalJson(existing.style) !== canonicalJson(selected.plan)) fail('DRAFT_CONFLICT')
        return clone(existing)
      }
      const task = await this.task(state, id, input.task, caller); check(); selected.check()
      await this.taskStyles(task, id, caller); check(); selected.check()
      const defaults = memberDefaults(state)
      const created: Draft = { draftId, version: 1, baseRevision: defaults.revision, target: { kind: 'generation' },
        scope: 'task', task: clone(input.task), style: clone(selected.plan), preview: null, dirty: true, updatedAt: Date.now() }
      state.drafts[draftId] = created; this.grant(state, caller.sessionId, draftId)
      return clone(created)
    })
    await current()
    const { selection: _selection, ...request } = input
    return this.prepareGenerationInternal({
      ...request,
      settingsDraft: { draftId, version: draft.version, ownerEpoch: id.ownerEpoch },
    }, caller,
    { ...control, signal, readHuman: () => { check(); selected.check(); return control.readHuman() }, assertCurrent: current })
  }
  private async prepareGenerationInternal(
    input: GenerationPreparationRequest | null | undefined,
    caller: Caller | undefined,
    control: { readHuman: () => unknown; signal?: AbortSignal; rightsRoot?: string; assertCurrent?(): Promise<void> },
  ): Promise<JsonValue> {
    if (!this.bindings.reserveExecution || !this.bindings.ingestExecution || !this.bindings.prepareGeneration) fail('GENERATION_PREPARATION_UNAVAILABLE')
    exact(input, ['settingsDraft', 'task', 'operationId', 'topic', 'cover', 'platformCopy', 'basePromptPath', 'dialoguePath'])
    exact(input.settingsDraft, ['draftId', 'version', 'ownerEpoch']); checkTask(input.task)
    if (!caller || !safeText(caller.sessionId) || caller.sessionId !== input.task.sessionId || !safeText(input.operationId) || !safeText(input.topic) || typeof control.readHuman !== 'function') fail('INVALID_REQUEST')
    if (input.platformCopy !== undefined) validatePlatformCopy(input.platformCopy)
    if (input.cover !== undefined) {
      exact(input.cover, ['title','subtitle','frameSeconds'])
      for (const key of ['title','subtitle'] as const) if (input.cover[key] !== undefined) validateContentText(input.cover[key],'cover.'+key,true)
      if (input.cover.frameSeconds !== undefined && (!Number.isFinite(input.cover.frameSeconds) || input.cover.frameSeconds < 0)) invalidField('cover.frameSeconds','大于或等于0的有限秒数')
    }
    const id = this.identity(true), session = this.owned(id, caller.sessionId)
    const rightsRoot = control.rightsRoot ?? session.cwd
    if (!safeText(rightsRoot) || !isAbsolute(rightsRoot) || resolve(rightsRoot) !== rightsRoot) fail('SOURCE_NOT_AUTHORIZED')
    const { signal, check, human } = this.captureGenerationSource(id, caller, control, () => {
      if ((control.rightsRoot ?? session.cwd) !== rightsRoot) fail('SOURCE_NOT_AUTHORIZED')
    })
    const draftRef = { draftId: input.settingsDraft.draftId, version: input.settingsDraft.version }
    const state = await this.store.read(id.ownerKey, check), draft = this.draft(state, draftRef, caller)
    check()
    if (draft.target.kind !== 'generation') fail('INVALID_REQUEST')
    await this.store.update(id.ownerKey, check, async (current) => {
      this.draft(current, draftRef, caller)
      const task = await this.task(current, id, input.task, caller)
      await this.taskStyles(task, id, caller)
    })
    const plan = clone(draft.style) as GenerationPlan
    const draftSource = { ref: draftRef, baseRevision: draft.baseRevision, scope: draft.scope, task: draft.task, plan }
    const sourcePins: Record<string, SourceFile & { kind: StoredSource['kind'] }> = {}
    for (const reference of plan.references) {
      const source = await this.authorizedSource(state, reference.sourceId, id, caller, caller.sessionId); check()
      if (source.kind !== reference.kind) fail('INVALID_SOURCE')
      sourcePins[reference.sourceId] = { path: source.path, sha256: source.sha256, kind: source.kind }
    }
    const file = async (raw: string): Promise<SourceFile> => {
      if (!safeText(raw, 4096)) fail('SOURCE_NOT_AUTHORIZED')
      const managed = raw.startsWith('workspace:')
      const selected = resolve(managed ? rightsRoot : session.cwd, managed ? raw.slice('workspace:'.length) : raw)
      this.bindings.assertContentReadPath(selected)
      const path = await realpath(selected); check(); this.bindings.assertContentReadPath(path)
      const stat = await lstat(path); check()
      if (!stat.isFile()) fail('SOURCE_NOT_AUTHORIZED')
      const bytes = await readFile(path); check()
      return { path, sha256: createHash('sha256').update(bytes).digest('hex') }
    }
    const readFiles = async (): Promise<{ basePrompt: SourceFile; dialogue?: SourceFile }> => ({
      basePrompt: await file(input.basePromptPath), ...(input.dialoguePath === undefined ? {} : {
        dialogue: await file(input.dialoguePath),
      }),
    })
    const files = await readFiles()
    const intent = {
      task: input.task,
      topic: input.topic,
      ...(input.cover === undefined ? {} : { cover:clone(input.cover) }),
      draft: draftSource,
      files,
      sources: sourcePins,
      humanSha256: sha(human),
    }
    const requestDigest = styleSha256(intent)
    const current = async (): Promise<void> => {
      check()
      const latest = await this.store.read(id.ownerKey, check), selected = this.draft(latest, draftRef, caller); check()
      const now = { ref: draftRef, baseRevision: selected.baseRevision, scope: selected.scope, task: selected.task, plan: selected.style }
      if (canonicalJson(now) !== canonicalJson(draftSource)) fail('DRAFT_CONFLICT')
      for (const reference of plan.references) {
        const source = await this.authorizedSource(latest, reference.sourceId, id, caller, caller.sessionId); check()
        if (canonicalJson({ path: source.path, sha256: source.sha256, kind: source.kind }) !== canonicalJson(sourcePins[reference.sourceId])) fail('SOURCE_CHANGED')
      }
      if (canonicalJson(await readFiles()) !== canonicalJson(files)) fail('SOURCE_CHANGED')
      const final = await this.store.read(id.ownerKey, check); this.draft(final, draftRef, caller); check()
      await control.assertCurrent?.(); check()
    }
    await current()
    const reservation = await this.bindings.reserveExecution({ task: input.task, operationId: input.operationId, kind: 'generate', title: input.topic, requestDigest,
      identities: { settingsDraft: { draftId: draftRef.draftId, version: draftRef.version, ownerEpoch: id.ownerEpoch } },
      snapshot: copyJson(intent),
    }, id.captured, caller); check()
    if (reservation.operationId !== input.operationId || !Number.isSafeInteger(reservation.version) || reservation.version < 1) fail('INVALID_RESERVATION')
    if (reservation.replayed) {
      await current()
      if (reservation.preparation !== undefined) return clone(reservation.preparation)
      if (!reservation.preparationRetryable) fail('EXECUTION_ALREADY_RESERVED')
    }
    let preparationReturned = false
    const ingest = async (kind: ExecutionEvent['kind'], payload: ExecutionEvent['payload']): Promise<void> => {
      check()
      if (!this.bindings.ingestExecution) fail('GENERATION_PREPARATION_UNAVAILABLE')
      await this.bindings.ingestExecution({ eventId: styleSha256(
        { operationId: input.operationId, kind, payload },
      ), operationId: input.operationId,
      workId: reservation.workId, version: reservation.version, kind, at: new Date().toISOString(), requestDigest, payload }, id.captured)
      check()
    }
    try {
      await current()
      const referenceBindings = plan.references.map((ref) => {
        const pin = sourcePins[ref.sourceId] ?? fail('SOURCE_CHANGED')
        return { ...ref, path: pin.path, ...(ref.kind === 'video' ? { sha256: pin.sha256 } : {}) }
      })
      const prepared = await this.bindings.prepareGeneration(clone(plan), clone(input), reservation, {
        captured: id.captured, signal, readHuman: control.readHuman, sourceFiles: clone(files), referenceBindings,
      }); check()
      await control.assertCurrent?.(); check()
      exact(prepared, ['preparation', 'preparationBinding'])
      if (!object(prepared.preparation) || !object(prepared.preparationBinding)) fail('PREPARATION_BINDING_INVALID')
      exact(prepared.preparationBinding, ['providerBinding', 'roleBindings'])
      const { preparation } = prepared
      const preparationPath = preparation.preparation_path
      const preparationSha256 = preparation.preparation_sha256
      const generationDigest = preparation.generation_digest
      const durableJobId = preparation.durable_job_id, durableRevision = preparation.durable_revision
      if (typeof preparationPath !== 'string' || typeof preparationSha256 !== 'string' || typeof generationDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(preparationSha256) || !/^[a-f0-9]{64}$/.test(generationDigest) ||
        typeof durableJobId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(durableJobId) ||
        typeof durableRevision !== 'number' || !Number.isSafeInteger(durableRevision) || durableRevision < 1) fail('PREPARATION_BINDING_INVALID')
      canonicalJson(prepared); preparationReturned = true
      const preparationBinding: JsonValue = { ...clone(prepared.preparationBinding), schemaVersion: 1,
        task: { sessionId: input.task.sessionId, taskId: input.task.taskId }, cwd: session.cwd,
        workId: reservation.workId, version: reservation.version, operationId: reservation.operationId,
        reservationId: reservation.reservationId,
        requestDigest, preparationPath, preparationSha256, generationDigest, durableJobId, durableRevision }
      canonicalJson(preparationBinding)
      await current()
      await ingest('progress', { stage: 'prepared', preparation, preparationBinding })
      await current()
      return clone(preparation)
    } catch (error) {
      await ingest(preparationReturned ? 'diagnostic' : 'failed', { code: preparationReturned ? 'PREPARATION_COMMIT_UNKNOWN' : 'PREPARATION_FAILED' }).catch(() => {})
      throw error
    }
  }
  /** Re-render an exact granted work version through the same version allocator. */
  repairWork(request: Extract<VideoWorkActionRequest, { action: 'repair' | 'reviseSubtitle' }>, bound: BoundVideoExecution, caller: Caller | undefined,
    control: WorkControl): Promise<RenderReceipt> {
    const operation = this.repairWorkInternal(request, bound, caller, control)
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  private async repairWorkInternal(request: Extract<VideoWorkActionRequest, { action: 'repair' | 'reviseSubtitle' }>, bound: BoundVideoExecution, caller: Caller | undefined,
    control: WorkControl): Promise<RenderReceipt> {
    const id = this.identity(), signal = control.signal ? AbortSignal.any([control.signal, this.controller.signal]) : this.controller.signal
    if (request.ownerEpoch !== id.ownerEpoch) fail('MEMBER_CHANGED')
    if (!this.bindings.reserveExecution || !this.bindings.ingestExecution || !safeText(request.operationId)) fail('EXECUTION_BINDING_UNAVAILABLE')
    if (bound.reservation.workId !== request.workId || bound.reservation.version !== request.version) fail('EXECUTION_BINDING_UNAVAILABLE')
    if (bound.ingestMemoTimedOut && request.operationId===bound.reservation.operationId) fail('EXECUTION_ALREADY_RESERVED')
    const coverTitles = request.action === 'reviseSubtitle' ? request.coverTitles : undefined
    const musicDraft = request.action === 'reviseSubtitle' && request.draftRefs !== undefined
    const editsSubtitles = request.action === 'reviseSubtitle' && Array.isArray(request.replacements) && request.replacements.length > 0
    if (request.action==='reviseSubtitle' && (!Array.isArray(request.replacements) || request.replacements.length>500 || !editsSubtitles && !musicDraft && !coverTitles)) fail('INVALID_REQUEST')
    if (musicDraft && request.draftRefs?.length !== 1) fail('MUSIC_DRAFT_MISMATCH')
    if (coverTitles) {
      exact(coverTitles, ['title','subtitle'])
      if (!Object.keys(coverTitles).length) fail('INVALID_REQUEST')
      for (const key of ['title','subtitle'] as const) if (coverTitles[key] !== undefined) validateContentText(coverTitles[key], 'request.coverTitles.'+key, true, request.recoveryOnly === true)
    }
    const coverRevision = request.action === 'repair' ? request.coverRevision : undefined
    if (coverRevision !== undefined) {
      exact(coverRevision, ['title','subtitle','frameSeconds','editedCover','platformCopy'])
      if (request.action !== 'repair' || request.targets?.some(target => target.kind !== 'cover')) fail('INVALID_REQUEST')
      for (const key of ['title','subtitle'] as const) if (coverRevision[key] !== undefined) validateContentText(coverRevision[key],'request.coverRevision.'+key,true, request.recoveryOnly === true)
      if (coverRevision.frameSeconds !== undefined && (!Number.isFinite(coverRevision.frameSeconds) || coverRevision.frameSeconds < 0)) fail('INVALID_REQUEST')
    }
    if (coverRevision?.platformCopy !== undefined) {
      validatePlatformCopy(coverRevision.platformCopy)
      const title = coverRevision.platformCopy.wechat_channels?.title
      if (!request.recoveryOnly && title !== undefined && wechatShortTitleIssue(title)) {
        invalidField('request.coverRevision.platformCopy.wechat_channels.title',
          '视频号短标题至少需要 6 个可见字符（空白不计），不得含标点。总宽度最多折合 16 个汉字或 32 个半角 ASCII 字符', title)
      }
    }
    if ((coverRevision?.editedCover || coverRevision?.platformCopy !== undefined) && !bound.receipt) fail('COVER_BASELINE_REQUIRED')
    if (coverRevision !== undefined && !bound.receipt && request.action === 'repair') return this.repairGeneratedCover(request, bound, id, caller, control, signal)
    const copyOnly = request.action === 'repair' && coverRevision?.platformCopy !== undefined
      && Object.keys(coverRevision).length === 1 && request.targets === undefined && !request.draftRefs?.length
    let mediaBase=bound
    let subtitleCoverPins: RetainedCoverFile[] | undefined
    const musicOnly=request.action==='repair'&&request.musicOnly===true
    if(musicOnly&&(!bound.receipt||request.coverRevision||request.targets||request.draftRefs?.length!==1))fail('INVALID_REQUEST')
    const rebuildWithSavedCovers = request.action === 'repair' && !musicOnly && !coverRevision
      && request.targets === undefined && !request.draftRefs?.length
      && object(bound.snapshot) && Array.isArray(bound.snapshot.subtitleCoverPins) && !bound.receipt?.artifacts.some(a=>a.kind==='cover')
    const addCoverTargets = request.action === 'repair' && coverRevision !== undefined && !Object.keys(coverRevision).length
      && request.targets?.length && !request.draftRefs?.length ? request.targets : undefined
    if((request.action==='reviseSubtitle'||musicOnly||rebuildWithSavedCovers||addCoverTargets)&&bound.receipt){
      if(!addCoverTargets&&bound.subtitleSourceVersion!==undefined){
        if(!control.readBase||bound.subtitleSourceVersion>=request.version)fail('COVER_VERSION_BINDING_INVALID')
        mediaBase=await control.readBase(bound.subtitleSourceVersion)
        if(mediaBase.reservation.workId!==request.workId||mediaBase.reservation.version!==bound.subtitleSourceVersion
          ||canonicalJson(mediaBase.task)!==canonicalJson(bound.task))fail('COVER_VERSION_BINDING_INVALID')
      }
      const snapshot=object(bound.snapshot)?bound.snapshot:{}
      const saved=snapshot.subtitleCoverPins??snapshot.reusedCovers
      const receipt = bound.receipt
      const declared=receipt.artifacts.filter(a=>a.kind==='cover').map(a=>({
        path:resolve(receipt.output_root,a.path),sha256:a.sha256,platform:a.platform,orientation:a.orientation,
        snapshotSha256:receipt.snapshot.sha256 }))
      const savedFiles: unknown[] = Array.isArray(saved) ? saved : []
      const existing: unknown[] = [...declared, ...clone(savedFiles)]
      const intersects = addCoverTargets?.some(target => target.kind === 'cover' && existing.some((pin) => {
        if (pin == null) fail('COVER_VERSION_BINDING_INVALID')
        return object(pin) && pin.platform === target.platform && pin.orientation === target.orientation
      }))
      if (!addCoverTargets || existing.length && !intersects) {
        if (!existing.every((pin): pin is RetainedCoverFile => object(pin)
          && typeof pin.path === 'string' && typeof pin.sha256 === 'string')) fail('COVER_VERSION_BINDING_INVALID')
        for (const pin of existing) {
          if (!bound.artifacts.some(a => ['image','cover'].includes(a.kind)
            && resolve(bound.cwd,a.path) === pin.path && a.sha256 === pin.sha256)) fail('COVER_VERSION_BINDING_INVALID')
          await pinnedFile(pin,true)
        }
        subtitleCoverPins = existing
      }
    }
    const {
      task, input, source, content, sourceBinding, ingest, composition, access: readAccess,
      retainInputs: retainWorkInputs, proofread, revisionPlan, coverSource, reusedCovers,
    } = await this.readWork(
      mediaBase, id, caller, control, signal, editsSubtitles, false, coverRevision !== undefined, coverRevision?.frameSeconds,
      request.action === 'repair' ? request.targets : [], copyOnly ? 'copy' : coverRevision?.editedCover ? 'upload' : musicOnly || musicDraft && !editsSubtitles ? 'music' : undefined)
    // Only reopening original footage consumes its original source grant. A bound clean PNG is independent of it.
    let original: ReturnType<typeof readCoverSourceAccess> = null
    if (!copyOnly && !coverRevision?.editedCover && coverSource?.originalRequest && !coverSource.image) {
      const origin = readCoverSourceAccess(await this.evidenceJson(coverSource.originalRequest, id))
      if (!origin) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
      const sameOriginal = coverSource.master
        ? coverSource.master.path === origin.source.path && coverSource.master.sha256 === origin.source.sha256
        : coverSource.editing && canonicalJson((await this.evidenceJson(coverSource.editing,id)).source) === canonicalJson(origin.source)
      if (!sameOriginal) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
      original = origin
    }
    const access = async (verifyBytes = true): Promise<void> => {
      await readAccess(verifyBytes)
      if (original) await this.inputAccess(original,id,undefined,false,verifyBytes)
    }
    const retainInputs = async (retained: Identity): Promise<void> => {
      await retainWorkInputs(retained)
      if (original) await this.inputAccess(original,retained,undefined,false,false)
    }
    let targets = request.action === 'repair' ? request.targets ?? input.snapshot.targets
      : revisionPlan || !editsSubtitles || musicDraft && !input.editing && !input.clip && source.sha256===input.source.sha256
        ? input.snapshot.targets : input.snapshot.targets.filter(target => target.kind !== 'editing')
    if (coverRevision !== undefined) {
      targets = targets.filter(target => target.kind === 'cover')
      for (const key of ['title','subtitle'] as const) if (coverRevision[key] !== undefined) content[key] = coverRevision[key]
      if (coverRevision.frameSeconds !== undefined) source.frameSeconds = coverRevision.frameSeconds
      if (coverRevision.platformCopy !== undefined) {
        const currentCopy = content.platformCopy
        if (!copyOnly && (!currentCopy || Object.keys(coverRevision.platformCopy).some(platform => !Object.hasOwn(currentCopy, platform)))) fail('INVALID_REQUEST')
        content.platformCopy = { ...currentCopy,...clone(coverRevision.platformCopy) }
        if(coverRevision.platformCopy.wechat_channels!==undefined)delete content.wechatTitleDraft
        validatePlatformCopy(content.wechatTitleDraft ? coverRevision.platformCopy : content.platformCopy)
      }
    }
    const editedCover = coverRevision?.editedCover && request.action === 'repair'
      ? await this.prepareEditedCover(request,bound,id,caller,access) : undefined
    if(editedCover) content.editedCover = editedCover.value
    const retainSubtitlePlan = musicOnly || !editsSubtitles && request.action==='reviseSubtitle' || revisionPlan || !bound.receipt
    let subtitleRevision = retainSubtitlePlan && input.subtitleRevision ? clone(input.subtitleRevision) : undefined
    let cueEdits = retainSubtitlePlan && !coverRevision ? input.snapshot.cueEdits : undefined
    let authoredCueRevision: Omit<AuthoredCueRevisionProof, 'actionSha256'> | undefined
    let revisionStyles = input.snapshot.styles
    if(subtitleCoverPins&&!addCoverTargets){
      targets=targets.filter(target=>target.kind!=='cover')
      if (mediaBase !== bound) {
        // The older version supplies media only. Copy belongs to the selected version.
        delete content.platformCopy
        delete content.wechatTitleDraft
        if (object(bound.snapshot) && object(bound.snapshot.content)) {
          for (const key of ['title','subtitle','platformCopy'] as const) {
            if (bound.snapshot.content[key] !== undefined) Object.assign(content, { [key]:clone(bound.snapshot.content[key]) })
          }
          if (bound.snapshot.content.wechatTitleDraft === true) content.wechatTitleDraft = true
        }
      }
      if (coverTitles && subtitleCoverPins.length) {
        const coverVersion = bound.coverSourceVersion ?? request.version
        const owner = coverVersion === request.version ? bound : await control.readBase?.(coverVersion)
        if (!owner?.receipt || owner.reservation.version !== coverVersion
          || coverVersion > request.version || owner.reservation.workId !== request.workId
          || canonicalJson(owner.task) !== canonicalJson(task) || !object(owner.snapshot)) fail('COVER_VERSION_BINDING_INVALID')
        const baseline = owner.snapshot as { source:RendererInput['source'];content:RendererInput['content'];styles:Styles;coverSource?:RendererInput['coverSource'] }
        revisionStyles = { ...input.snapshot.styles,covers:clone(baseline.styles.covers) }
        for (const key of ['title','subtitle'] as const) if (baseline.content[key]!==undefined) content[key]=baseline.content[key]
        if (baseline.source.sha256===source.sha256) {
          if (baseline.source.frameSeconds===undefined) delete source.frameSeconds
          else source.frameSeconds=baseline.source.frameSeconds
        }
        else {
          // A cover-only revision selected an output-frame on a previous film. Replay its actual raw frame in the new edit.
          const editPin=baseline.coverSource?.editing, resultPin=owner.receipt.facts?.rendererResult
          if (!editPin || !resultPin || resultPin.path!=='render-result.json') fail('COVER_FRAME_MAPPING_UNAVAILABLE')
          const edit=await this.evidenceJson(editPin,id)
          const result=await this.evidenceJson({ ...resultPin,path:resolve(owner.receipt.output_root,resultPin.path) },id)
          const frame=result.cleanCoverFrame??edit.cleanCoverFrame
          const rate=object(edit.comparison) ? edit.comparison.frameRate : undefined
          if (result.requestSha256!==owner.receipt.request_sha256 || result.sourceSha256!==baseline.source.sha256
            || !object(edit.source) || edit.source.sha256!==source.sha256 || !object(frame)
            || typeof frame.sourceFrame!=='number' || !Number.isSafeInteger(frame.sourceFrame) || frame.sourceFrame<0
            || typeof rate!=='string' || !/^[1-9][0-9]*(?:\/[1-9][0-9]*)?$/u.test(rate)) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
          const [numerator, denominator = '1'] = rate.split('/')
          source.frameSeconds = frame.sourceFrame * Number(denominator) / Number(numerator)
        }
        Object.assign(content,coverTitles)
        targets.push(...subtitleCoverPins.map(pin => validateTarget({ kind:'cover', platform:pin.platform, orientation:pin.orientation })))
        subtitleCoverPins=undefined
      } else if(coverTitles) Object.assign(content,coverTitles)
    }
    if((musicOnly||musicDraft)&&!targets.some(t=>t.kind==='editing'))fail('WORK_MUSIC_BASELINE_UNAVAILABLE')
    if (request.action === 'reviseSubtitle' && editsSubtitles) {
      if (!proofread) fail('INVALID_REQUEST')
      const indices = new Set<number>()
      const sentences = request.replacements[0]?.endWordIndex !== undefined
      const changes = new Map((revisionPlan?.replacements ?? []).map(item => [item.wordIndex, item.text]))
      if (sentences && input.subtitleDisplay?.basis === 'AUTHORED_CUES' && Array.isArray(input.content.subtitleCues) && input.content.subtitleCues.length) {
        // A delivered version sealed as authored whole sentences: text edits keep the sealed times,
        // and only a split needs source word evidence.
        const subtitleTarget = targets.find(target => target.kind === 'subtitle')
        if (!subtitleTarget) fail('SUBTITLE_CUE_TIMELINE_INVALID')
        const limit = Math.min(12, (getStyle(input.snapshot.styles, subtitleTarget) as SubtitleStyle).maxCharsPerLine)
        for (const item of request.replacements) if (item.text !== '' && Array.from(item.text).length > limit) fail('INVALID_SUBTITLE_CUE_EDIT')
        let rawWords = content.transcripts?.length && content.wav
          ? (await this.readTranscriptWords(content.transcripts, content.wav, path => readFile(path, { flag: readFlags }), access)).words
          : null
        if (!rawWords && request.replacements.some(item => object(item) && (item as Record<string, unknown>).split !== undefined)) {
          // Only a split needs the sealed transcript words of this work's own chain root.
          // A pure text edit never reads them and never depends on that evidence.
          const evidence = await this.authoredSourceWords(mediaBase, control, source, access)
          if (!evidence.ok) fail(evidence.code)
          rawWords = evidence.words
        }
        const sourceWords = rawWords ? rawWords.map((word, wordIndex) => ({
          wordIndex,
          text: (word as { text?: string; word?: string }).text ?? (word as { word?: string }).word ?? '',
          start: (word as { start?: number }).start
            ?? (word as { startSeconds?: number }).startSeconds ?? Number.NaN,
          end: (word as { end?: number; endSeconds?: number }).end ?? (word as { endSeconds?: number }).endSeconds ?? Number.NaN,
        })) : null
        // A split boundary is only accepted inside one sealed segment of the parent version, so the
        // parent's own verified editing evidence decides. A pure text edit never reads it.
        let sealedSegments: object[] | null = null
        if (request.replacements.some(item => object(item) && (item as Record<string, unknown>).split !== undefined)) {
          const parentReceipt = mediaBase.receipt ?? fail('SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE')
          if (!Array.isArray(parentReceipt.artifacts)) fail('SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE')
          const editingEvidence = parentReceipt.artifacts.filter(item => item.kind === 'receipt' && item.role === 'editing')
          const artifact = editingEvidence[0]
          if (editingEvidence.length !== 1 || !artifact) fail('SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE')
          const document = await this.evidenceJson({
            ...artifact, path: resolve(parentReceipt.output_root, artifact.path),
          }, id)
          sealedSegments = Array.isArray(document.segments) ? document.segments as object[] : null
        }
        const frameRate = input.snapshot.ingest?.clock.frameRate
        const sourceFps = object(frameRate) && Number.isFinite(frameRate.numerator)
          && Number.isFinite(frameRate.denominator) && frameRate.denominator > 0
          ? frameRate.numerator / frameRate.denominator : Number.NaN
        const revised = reviseAuthoredCues({
          cues: input.content.subtitleCues,
          replacements: request.replacements,
          wordIndices: revisionPlan?.wordIndices ?? null,
          sourceWords,
          segments: sealedSegments,
          sourceFps,
        })
        if (!revised.ok) fail(revised.code)
        content.subtitleCues = revised.cues as NonNullable<typeof content.subtitleCues>
        authoredCueRevision = {
          baseReservationId: mediaBase.reservation.reservationId,
          baseRequestDigest: mediaBase.requestDigest,
          cuesSha256: styleSha256(content.subtitleCues),
        }
      } else if (sentences) {
        if (!revisionPlan?.cues || input.subtitleDisplay?.basis !== 'TRANSCRIPT_WORDS') fail('SUBTITLE_CUE_TIMELINE_INVALID')
        const edits = request.replacements.map((item) => {
          exact(item, ['wordIndex','endWordIndex','text'])
          if (typeof item.endWordIndex !== 'number') fail('INVALID_REQUEST')
          return { wordIndex:item.wordIndex,endWordIndex:item.endWordIndex,text:item.text }
        })
        const words = proofread.words.map(w=>({ word:w.text,start:w.startSeconds,end:w.endSeconds }))
        const subtitleTarget = targets.find(target=>target.kind==='subtitle')
        if (!subtitleTarget) fail('SUBTITLE_CUE_TIMELINE_INVALID')
        const style = getStyle(input.snapshot.styles,subtitleTarget) as SubtitleStyle
        projectSubtitleCueEdits(revisionPlan.cues, words, revisionPlan.wordIndices, edits, Math.min(12,style.maxCharsPerLine))
        // A later edit replaces the full previously displayed row or explicitly repartitions it.
        const carried = (cueEdits ?? []).filter(
          old=>!edits.some(edit=>edit.wordIndex<=old.endWordIndex && old.wordIndex<=edit.endWordIndex),
        )
        cueEdits = [...carried,...edits].sort((a,b)=>a.wordIndex-b.wordIndex)
      } else for (const item of request.replacements) {
        exact(item, ['wordIndex', 'text'])
        if (!Number.isSafeInteger(item.wordIndex) || item.wordIndex < 0
          || item.wordIndex >= proofread.words.length || indices.has(item.wordIndex)
          || typeof item.text !== 'string' || !item.text.trim() || Array.from(item.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(item.text)) fail('INVALID_REQUEST')
        indices.add(item.wordIndex)
        const index = revisionPlan ? revisionPlan.wordIndices[item.wordIndex] : item.wordIndex
        if (index === undefined) fail('SUBTITLE_CUE_TIMELINE_INVALID')
        changes.set(index, item.text)
      }
      if (!sentences && cueEdits?.length) {
        cueEdits = reconcileSubtitleCueWords(cueEdits,request.replacements,proofread.words.map(word=>word.text))
        const target = targets.find(item=>item.kind==='subtitle')
        if (!target || cueEdits.some(
          row=>Array.from(row.text).length>Math.min(12,(getStyle(input.snapshot.styles,target) as SubtitleStyle).maxCharsPerLine),
        ))
          fail('INVALID_SUBTITLE_CUE_EDIT')
      }
      if (changes.size > 1000) fail('INVALID_REQUEST')
      if (content.subtitleCues?.length) {
        content.subtitleCues = content.subtitleCues.map((cue, index) => {
          const text=changes.get(index);if(text===undefined)return cue
          if (!cue.layers) return { ...cue, text }
          const [layer] = cue.layers
          if (cue.layers.length !== 1 || !layer) fail('SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN')
          return { ...cue, text, layers: [{ ...layer, text }] }
        })
      } else if (changes.size) subtitleRevision = { originalMaster: {
        path: source.path,
        sha256: source.sha256,
      }, baseTranscriptRefs: clone(content.transcripts ?? fail('TRANSCRIPT_NOT_AVAILABLE')),
      replacements: [...changes].sort(([a], [b]) => a - b).map(([wordIndex, text]) => ({ wordIndex, text })) }
      if (!targets.some(target => target.kind === 'subtitle')) targets = [...targets, { kind: 'subtitle' }]
    }
    const dialoguePlan = retainSubtitlePlan && input.snapshot.dialoguePlan ? clone(input.snapshot.dialoguePlan) : undefined
    if(dialoguePlan?.dialogue)dialoguePlan.dialogue.operationId=request.operationId
    if(dialoguePlan?.dialogue&&!musicOnly){
      const dialogue=dialoguePlan.dialogue
      const { words }=await this.readTranscriptWords(content.transcripts,content.wav,path=>readFile(path,{ flag:readFlags }),access)
      const old=new Map(dialogue.corrections.map(c=>[c.wordIndex,c]))
      dialogue.contextProposalCount??=dialogue.corrections.filter(c=>c.evidence.kind==='CONTEXT_ONLY'&&c.text!==c.originalText).length
      dialogue.corrections=(subtitleRevision?.replacements??(!bound.receipt ? dialogue.corrections.map(
        c=>({ wordIndex:c.wordIndex,text:c.text }),
      ) : [])).map((change)=>{
        const previous=old.get(change.wordIndex)
        return previous?.text===change.text&&(!bound.receipt||input.subtitleRevision?.replacements.some(
          c=>c.wordIndex===change.wordIndex&&c.text===change.text,
        ))?previous:
          { wordIndex:change.wordIndex,originalText:words[change.wordIndex]?.text ?? fail('TRANSCRIPT_REVISION_MISMATCH'),text:change.text,
            evidence:{ kind:'EXPLICIT_REVISION' as const,note:'已授权作品字幕修订请求；未声明已听辨音频' } }
      })
      // Uncertain proposals remain audit evidence; they never override the explicit revision.
      for(const previous of old.values())if(previous.evidence.kind==='CONTEXT_ONLY'
        &&!dialogue.corrections.some(c=>c.wordIndex===previous.wordIndex))dialogue.corrections.push(previous)
    }
    if (!Array.isArray(targets) || !targets.length && !copyOnly) fail('INVALID_STYLE')
    targets.forEach(validateTarget)
    const workActionRequest = copyJson({
      action: request.action, workId: request.workId, version: request.version, operationId: request.operationId,
      ...(request.outputDirectory === undefined ? {} : { outputDirectory: request.outputDirectory }),
      ...(request.action === 'reviseSubtitle' ? { replacements: clone(request.replacements),
        ...(coverTitles ? { coverTitles:clone(coverTitles) } : {}), ...(musicDraft ? { draftRefs:clone(request.draftRefs) } : {}) } : {
        ...(Object.hasOwn(request, 'draftRefs') ? { draftRefs: clone(request.draftRefs) } : {}),
        ...(musicOnly ? { musicOnly:true } : {}),
        ...(Object.hasOwn(request, 'targets') ? { targets: clone(request.targets) } : {}),
        ...(coverRevision === undefined ? {} : { coverRevision: clone(coverRevision) }),
      }) })
    const inheritedEditing = musicOnly || musicDraft ? undefined : coverRevision !== undefined ? null : !bound.receipt ? input.editing : revisionPlan ? request.action === 'reviseSubtitle' || !request.draftRefs?.length ? revisionPlan.editing : undefined : subtitleRevision ? null : undefined
    const segmentFrames = revisionPlan?.segments as { sourceStartFrame: number; sourceEndFrame: number }[] | undefined
    const sealedFrames = segmentFrames && sealedFrameRanges(segmentFrames)
    const revisionEditing = inheritedEditing?.selection && sealedFrames
      ? { ...inheritedEditing, selection: { ...inheritedEditing.selection, frameRanges: sealedFrames } }
      : inheritedEditing
    // The ingest came from the actual media ancestor, which a cover-only version is not.
    // Trusted ASR preparation evidence keeps its own producer, bound to that same ingest.
    const producerBase = mediaBase.receipt ? mediaBase : bound
    const producerReceipt = producerBase.receipt
    const producerRequestFileSha256 = producerReceipt?.facts?.requestFileSha256
    const producerSnapshot = object(producerBase.snapshot) ? producerBase.snapshot : null
    const asrEvidence = mediaBase.receipt?.facts?.asr ?? (!mediaBase.receipt && object(bound.snapshot) ? bound.snapshot.asr : undefined)
    const historicalProducer = !asrEvidence && producerReceipt && typeof producerRequestFileSha256 === 'string' && ingest ? await (async () => {
      const original = await this.sealedRenderRequest({
        path: join(producerReceipt.output_root, 'render-request.json'), sha256: producerRequestFileSha256 }, id)
      if (original.requestSha256 !== producerReceipt.request_sha256 || !producerSnapshot
        || canonicalJson(original.snapshot.rendererIdentity) !== canonicalJson(producerSnapshot.rendererIdentity)
        || canonicalJson(original.ingest ?? null) !== canonicalJson(ingest)) fail('RENDER_REQUEST_CHANGED')
      const producer = sealedProducer(original.snapshot, original.runtime)
      return { rendererIdentity: clone(producer.rendererIdentity), runtime: clone(producer.runtime) }
    })() : undefined
    const payload = await this.render({ action: 'render', ownerEpoch: request.ownerEpoch, operationId: request.operationId, task,
      ...(coverRevision === undefined && input.lockedDialogue ? { lockedDialogue: input.lockedDialogue } : {}),
      ...(request.recoveryOnly ? { recoveryOnly: true as const } : {}),
      draftRefs: request.draftRefs ?? [], targets: clone(targets), content: {}, source: {
        path: source.path,
        sha256: source.sha256,
      }, redoOfVersion: request.version, ...(request.outputDirectory === undefined ? {} : { outputDirectory: request.outputDirectory }),
    }, id, caller, signal,
    { defaultsRevision: input.snapshot.defaultsRevision, styles: frozenStyles(revisionStyles, targets),
      source, ...(historicalProducer ? { historicalProducer } : {}), coverSource, reusedCovers, subtitleCoverPins,
      ...(coverRevision === undefined && input.pauseAsr ? { pauseAsr: input.pauseAsr } : {}),
      ...(coverRevision !== undefined ? {
        publicationVideo:{ workId:bound.reservation.workId,version:bound.reservation.version,path:source.path,sha256:source.sha256 },
      } : {}), ...(ingest ? { ingest } : {}), ...(composition ? { composition } : {}), ...(sourceBinding ? { sourceBinding } : {}), content,
      // Single-final revisions reapply the original edit to the source; legacy revisions use their clean master.
      ...(coverRevision === undefined && input.clip ? { clip:clone(input.clip) } : {}), editing: revisionEditing,
      ...(cueEdits?.length ? { cueEdits } : {}), ...(subtitleRevision ? { subtitleRevision } : {}),
      ...(authoredCueRevision ? { authoredCueRevision: {
        ...authoredCueRevision, actionSha256: styleSha256(workActionRequest),
      } } : {}),
      ...(dialoguePlan ? { dialoguePlan } : {}),
      ...(coverRevision === undefined
        && (mediaBase.receipt?.facts?.asr ?? (!mediaBase.receipt && object(bound.snapshot) ? bound.snapshot.asr : undefined)) ? {
          asr: clone(mediaBase.receipt?.facts?.asr ?? (bound.snapshot as { asr:AsrReviewEvidence }).asr),
        } : {}),
      workActionRequest, assertCurrent: editedCover ? async (bytes)=>{await access(bytes);await editedCover.check(bytes)} : access,
      retainInputs: editedCover ? async (retained)=>{await retainInputs(retained);await editedCover.retain(retained)} : retainInputs })
    await access()
    if (payload.action !== 'render') fail('RENDER_FAILED')
    return payload.render
  }
  /** Safe word indices for exactly the transcript sequence consumed by reviseSubtitle. */
  proofreadWork(bound: BoundVideoExecution, caller: Caller | undefined, control: WorkReadControl): Promise<WorkProofread> {
    const operation = (async () => {
      const id = this.identity(), signal = control.signal ? AbortSignal.any(
        [control.signal, this.controller.signal],
      ) : this.controller.signal
      if (control.readSourceSession) id.readOnlySource = { sessionId: bound.task.sessionId, session: control.readSourceSession }
      const work = await this.readWork(bound, id, caller, control, signal, true, true)
      await work.access()
      return work.proofread ?? fail('TIMELINE_NOT_VERIFIED')
    })()
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  /**
   * Sealed transcript words of this work's own version chain root, or an explicit reason.
   * The root must belong to the same work and the same source; a pure text edit never calls this.
   */
  private async authoredSourceWords(
    base: BoundVideoExecution, control: WorkControl, source: Source, access: () => Promise<void>,
  ): Promise<{ ok: true; words: WorkWord[] } | { ok: false; code: string }> {
    if (!control.readBase) return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' }
    let version = base
    const seen = new Set<number>([base.reservation.version])
    for (;;) {
      const snapshot = object(version.snapshot) ? version.snapshot : {}
      const declared = typeof snapshot.redoOfVersion === 'number' ? snapshot.redoOfVersion : version.receipt?.redo_of_version
      if (declared === null || declared === undefined) break
      if (!Number.isSafeInteger(declared) || declared < 1 || declared >= version.reservation.version || seen.has(declared)) {
        return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH' }
      }
      const prior = await control.readBase(declared)
      if (prior.reservation.workId !== base.reservation.workId || prior.reservation.version !== declared
        || canonicalJson(prior.task) !== canonicalJson(base.task)) {
        return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_VERSION_MISMATCH' }
      }
      seen.add(declared); version = prior
    }
    const root = object(version.snapshot) ? version.snapshot : {}
    const rootContent = object(root.content) ? root.content : {}
    const rootSource = object(root.source) ? root.source : {}
    const isSourceFile = (value: unknown): value is SourceFile =>
      object(value) && typeof value.path === 'string' && typeof value.sha256 === 'string'
    if (!Array.isArray(rootContent.transcripts) || !rootContent.transcripts.length
      || !rootContent.transcripts.every(isSourceFile) || !isSourceFile(rootContent.wav)) {
      return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' }
    }
    if (!('sha256' in source) || typeof source.sha256 !== 'string' || rootSource.sha256 !== source.sha256) return { ok: false, code: 'SUBTITLE_SPLIT_EVIDENCE_SOURCE_MISMATCH' }
    try {
      const { words } = await this.readTranscriptWords(
        rootContent.transcripts, rootContent.wav,
        path => readFile(path, { flag: readFlags }), access,
      )
      return { ok: true, words }
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
      return { ok: false, code: typeof code === 'string' && /^[A-Z0-9_]{1,100}$/.test(code) ? code : 'SUBTITLE_SPLIT_EVIDENCE_UNAVAILABLE' }
    }
  }
  /**
   * Word-level read projection for a delivered version sealed as authored whole sentences.
   * The renderer's final subtitle document carries one synthetic word per sealed sentence, so a
   * card that reads it can never offer an intra-sentence cut. An unavailable evidence chain is
   * reported as an explicit reason; text editing stays available either way.
   */
  authoredCueTimeline(bound: BoundVideoExecution, caller: Caller | undefined, control: WorkReadControl):
  Promise<
    { ok: true; evidence: { available: boolean; reason: string | null }; words: unknown[]; cues: unknown[] } | { ok: false; code: string }
  > {
    const id = this.identity(), signal = control.signal ? AbortSignal.any(
      [control.signal, this.controller.signal],
    ) : this.controller.signal
    if (control.readSourceSession) id.readOnlySource = { sessionId: bound.task.sessionId, session: control.readSourceSession }
    // One request proves its originals once; the scope never outlives the request.
    const scope = openPinScope(id, caller, bound.task.sessionId)
    const operation = pinScopes.run(scope, async () => {
      const work = await this.readWork(bound, id, caller, control, signal, true, true)
      await work.access()
      const receipt = bound.receipt
      if (!receipt || !Object.is(receipt.schema_version, 'baishang-video-settings-render.v1')
        || receipt.session_id !== bound.task.sessionId || receipt.task_id !== bound.task.taskId
        || receipt.work_id !== bound.reservation.workId || receipt.version !== bound.reservation.version
        || !object(receipt.snapshot)) fail('TIMELINE_NOT_VERIFIED')
      const input = work.input
      if (input.subtitleDisplay?.basis !== 'AUTHORED_CUES' || !Array.isArray(input.content.subtitleCues) || !input.content.subtitleCues.length) {
        fail('SUBTITLE_CUE_TIMELINE_INVALID')
      }
      if (!Array.isArray(receipt.artifacts)) fail('TIMELINE_NOT_VERIFIED')
      const artifacts = receipt.artifacts
      const pick = (kind: string, role: string) => {
        const matches = artifacts.filter(item => item.kind === kind && item.role === role)
        const artifact = matches[0]
        if (matches.length !== 1 || !artifact) fail('TIMELINE_NOT_VERIFIED')
        return artifact
      }
      const final = pick('video', 'final-video'), subtitle = pick('transcript', 'final-subtitle')
      const mapped = pick('transcript', 'mapped-transcript'), editing = pick('receipt', 'editing')
      const read = (artifact: Artifact) => this.evidenceJson({ ...artifact, path: resolve(receipt.output_root, artifact.path) }, id)
      const data = await read(subtitle)
      const binding = object(data.binding) ? data.binding : {}
      const pin = object(binding.snapshot) ? binding.snapshot : {}
      if (data.schemaVersion !== 1 || data.status !== 'SUBTITLE_DATA_NOT_QC' || data.videoSha256 !== final.sha256
        || binding.requestSha256 !== receipt.request_sha256
        || pin.id !== receipt.snapshot.id || pin.sha256 !== receipt.snapshot.sha256
        || !Array.isArray(data.cues) || !data.cues.length) fail('TIMELINE_NOT_VERIFIED')
      const transcript = await read(mapped)
      // The sealed mapped transcript must be the ledger's own authored sentences, not an ASR run.
      if (transcript.provenance !== 'AUTHORED_TIMED_SUBTITLES_NOT_ASR' || transcript.asr_run !== false
        || canonicalJson(transcript.authored_cues) !== canonicalJson(input.content.subtitleCues)) fail('SUBTITLE_CUE_TIMELINE_INVALID')
      const evidenceDocument = await read(editing)
      const rate = input.snapshot.ingest?.clock.frameRate
      const sourceFps = object(rate) && Number.isFinite(rate.numerator) && Number.isFinite(rate.denominator) && rate.denominator > 0
        ? rate.numerator / rate.denominator : Number.NaN
      const words = await this.authoredSourceWords(bound, control, work.source, () => work.access())
      return deriveAuthoredCueTimeline({
        outputCues: data.cues as object[],
        authoredCues: input.content.subtitleCues,
        sourceWords: words.ok ? words.words.map(word => ({
          wordIndex: word.wordIndex, text: word.text, start: word.startSeconds, end: word.endSeconds,
        })) : null,
        segments: Array.isArray(evidenceDocument.segments) ? evidenceDocument.segments as object[] : null,
        sourceFps,
        evidenceReason: words.ok ? undefined : words.code,
      })
    })
    this.operations.add(operation)
    void operation.finally(() => { this.operations.delete(operation); void scope.dispose() }).catch(() => {})
    return operation
  }
  /** Host report authority only: recheck source grants without another ingest/probe. */
  assertReportSource(
    input: RendererInput,
    caller: Caller | undefined,
    control: WorkReadControl & { verifyBytes?: boolean },
  ): Promise<void> {
    const operation = (async () => {
      const id = this.identity(), signal = control.signal ? AbortSignal.any(
        [control.signal, this.controller.signal],
      ) : this.controller.signal
      const check = async () => { id.check(); signal.throwIfAborted(); await control.assertCurrent(); id.check(); signal.throwIfAborted() }
      await check()
      if (control.readSourceSession) id.readOnlySource = { sessionId: input.snapshot.sessionId, session: control.readSourceSession }
      if (input.mode !== 'final' || input.snapshot.ownerKey !== id.ownerKey || !input.snapshot.sessionId) fail('SOURCE_NOT_AUTHORIZED')
      const binding = input.snapshot.sourceBinding
      if (!binding || !('sourceId' in binding || 'sessionId' in binding)) fail('SOURCE_NOT_AUTHORIZED')
      const session = this.owned(id, input.snapshot.sessionId, false)
      if (caller && this.owned(id, caller.sessionId, false).cwd !== session.cwd) fail('TASK_NOT_OWNED')
      await this.inputAccess(input, id, undefined, true, control.verifyBytes!==false)
      await check()
    })()
    this.operations.add(operation); void operation.finally(() => this.operations.delete(operation)).catch(() => {})
    return operation
  }
  private async prepareEditedCover(request: Extract<VideoWorkActionRequest,{ action:'repair' }>, bound: BoundVideoExecution,
    id: Identity, caller: Caller | undefined, access: (verifyBytes?:boolean)=>Promise<void>) {
    const changes=request.coverRevision, uploads=changes?.editedCover, refs=request.draftRefs, targets=request.targets
    if(caller?.tool||!changes||Object.keys(changes).join()!=='editedCover'||!uploads
      ||Object.keys(uploads).sort().join()!=='imageReceiptId,projectReceiptId'
      ||!Object.values(uploads).every(value=>safeText(value)&&value.length<=256)||uploads.imageReceiptId===uploads.projectReceiptId
      ||refs?.length!==1||!safeText(refs[0]?.draftId)||!Number.isSafeInteger(refs[0].version)||refs[0].version<1
      ||targets?.length!==1||targets[0]?.kind!=='cover'||!this.bindings.resolveEditedCover||!this.bindings.captureUploadAuthority)fail('COVER_BINDING_INVALID')
    const target=targets[0], covers=(bound.inheritedEditorCovers??bound.receipt?.artifacts)?.filter(item=>item.kind==='cover'&&item.platform===target.platform&&item.orientation===target.orientation)
    const cover = covers?.[0]
    if (covers?.length !== 1 || !cover) fail('COVER_BASELINE_REQUIRED')
    if(!('width'in cover)||!('height'in cover)||!Number.isSafeInteger(cover.width)||!Number.isSafeInteger(cover.height))fail('COVER_BINDING_INVALID')
    const receipt = bound.receipt ?? fail('COVER_BASELINE_REQUIRED')
    const base={ path:resolve(receipt.output_root,cover.path),sha256:cover.sha256 }
    if(!bound.artifacts.some(item=>item.sha256===base.sha256&&resolve(bound.cwd,item.path)===base.path))fail('COVER_BINDING_INVALID')
    const expected: import('./types.ts').EditedCoverBinding={ ownerEpoch:request.ownerEpoch,sessionId:bound.task.sessionId,taskId:bound.task.taskId,
      workId:request.workId,workVersion:request.version,draftId:refs[0].draftId,draftVersion:refs[0].version,sourceSha256:cover.sha256,
      target:{ platform:target.platform,orientation:target.orientation },canvas:{ width:cover.width,height:cover.height } }
    const grants=Object.values(uploads).map(receiptId=>this.bindings.captureUploadAuthority?.(bound.task.sessionId,receiptId) ?? fail('COVER_BINDING_INVALID'))
    const current=async()=>{id.check();await access(false);grants.forEach((grant) => { grant.check() });id.check()}
    await current();this.bindings.assertContentReadPath(base.path);await pinnedFile(base,true);await current()
    const value=await this.bindings.resolveEditedCover(bound.task.sessionId,uploads,expected)
    if(canonicalJson(value.binding)!==canonicalJson(expected))fail('COVER_BINDING_INVALID')
    await current()
    const check=async(verifyBytes=true)=>{await current();if(verifyBytes)for(const pin of [base,value.image,value.project]){
      this.bindings.assertContentReadPath(pin.path);await pinnedFile(pin,true);await current()
    }}
    await check()
    return { value,check,retain:async(retained:Identity)=>{retained.check();for(const receiptId of Object.values(uploads))
      retained.retainUpload?.({ sessionId:bound.task.sessionId,receiptId });await current();retained.check()} }
  }
  /** A delivered provider video needs no render receipt or original ASR to receive its first cover. */
  private async repairGeneratedCover(request: Extract<VideoWorkActionRequest, { action:'repair' }>, bound: BoundVideoExecution, id: Identity,
    caller: Caller | undefined, control: WorkControl, signal: AbortSignal): Promise<RenderReceipt> {
    const task = clone(bound.task), changes = request.coverRevision ?? fail('INVALID_REQUEST')
    checkTask(task)
    const prior = bound.snapshot as { topic?:string;cover?:{ title?:string;subtitle?:string;frameSeconds?:number } } | null | undefined
    const videos = bound.artifacts.filter(item=>item.kind==='video')
    const [video] = videos
    if (bound.reservation.status !== 'COMPLETED' || videos.length !== 1 || !video || !prior || typeof prior.topic !== 'string') fail('VIDEO_NOT_READY')
    const frameSeconds = changes.frameSeconds ?? prior.cover?.frameSeconds
    const source = { path:resolve(bound.cwd,video.path),sha256:video.sha256,kind:'video' as const,...(frameSeconds===undefined?{}:{ frameSeconds }) }
    const title=changes.title ?? prior.cover?.title
    if(typeof title!=='string'||!title.trim())fail('COVER_TITLE_REQUIRED')
    const subtitle = changes.subtitle ?? prior.cover?.subtitle
    const content: RendererInput['content'] = { title, ...(subtitle === undefined ? {} : { subtitle }) }
    const access = async (verifyBytes = true): Promise<void> => {
      id.check();signal.throwIfAborted();await control.assertCurrent();id.check();signal.throwIfAborted()
      if (this.owned(id,task.sessionId).cwd !== bound.cwd || caller && this.owned(id,caller.sessionId).cwd !== bound.cwd) fail('TASK_NOT_OWNED')
      this.bindings.assertContentReadPath(source.path)
      if (verifyBytes) await pinnedFile(source,true)
      await control.assertCurrent();id.check();signal.throwIfAborted()
    }
    await access()
    const targets: Target[] = request.targets ?? [{ kind:'cover',platform:'douyin',orientation:'vertical' }]
    if (!targets.length || targets.some(target=>target.kind!=='cover')) fail('INVALID_REQUEST')
    targets.forEach(validateTarget)
    const frozen = await this.store.update(id.ownerKey,id.check,async (state)=>{
      const record = await this.task(state,id,task,caller)
      return this.taskStyles(record,id,caller,undefined,targets)
    })
    await access()
    const { ownerEpoch: _owner, recoveryOnly: _recovery, ...workFields } = request
    const workActionRequest = copyJson(workFields)
    const payload = await this.render({ action:'render',ownerEpoch:request.ownerEpoch,operationId:request.operationId,task,targets,
      ...(request.recoveryOnly ? { recoveryOnly:true as const } : {}),
      content:{},source:{ path:source.path,sha256:source.sha256 },redoOfVersion:request.version,draftRefs:request.draftRefs ?? [],
      ...(request.outputDirectory===undefined?{}:{ outputDirectory:request.outputDirectory }) },id,caller,signal,
    { defaultsRevision:frozen.revision,styles:frozen.styles,source,sourceBinding:{ sessionId:task.sessionId },content,editing:null,
      coverSource:{ master:{ path:source.path,sha256:source.sha256 } },
      publicationVideo:{ workId:bound.reservation.workId,version:bound.reservation.version,path:source.path,sha256:source.sha256 },
      workActionRequest,assertCurrent:access,retainInputs:async (retained)=>{retained.check();await access();retained.check()} })
    await access()
    if (payload.action !== 'render') fail('RENDER_FAILED')
    return payload.render
  }
  /** Recover a failed local input for a different version. The original render claim remains terminal. */
  private async readPreFreezeWork(
    bound: BoundVideoExecution, id: Identity, caller: Caller | undefined, control: WorkControl, signal: AbortSignal,
  ) {
    const { task, reservation } = bound, intent = bound.snapshot
    if (!control.assertWriterNotPrepared || !object(intent) || bound.artifacts.length ||
        styleSha256(intent)!==bound.requestDigest || canonicalJson(task)!==canonicalJson(intent.task)) fail('EXECUTION_BINDING_UNAVAILABLE')
    const recoveredFields = ['asr','content','dialoguePlan','draftRefs','editing','fonts','ingest','redoOfVersion','rendererIdentity',
      'runtime','source','styles','subtitleDisplay','subtitleRevision','targets','task','sourceBinding','outputDirectory','clip']
    if (Object.keys(intent).some(field=>!recoveredFields.includes(field))) fail('EXECUTION_BINDING_UNAVAILABLE')
    const lease = async () => {
      id.check(); signal.throwIfAborted(); await control.assertCurrent()
      if (this.owned(id,task.sessionId).cwd!==bound.cwd || caller && this.owned(id,caller.sessionId).cwd!==bound.cwd) fail('TASK_NOT_OWNED')
      const state = await this.store.readAuthority(id.ownerKey, () => { id.check() })
      const saved = state.tasks[taskKey(task)]
      if (this.asrOperations.has(this.asrKey(id,task,reservation.operationId)) || !saved ||
          saved.versions.some(v=>v.version===reservation.version) ||
          saved.renderOperations?.[reservation.operationId]?.attempts.at(-1)?.phase!=='EFFECTS_POSSIBLE') fail('EXECUTION_BINDING_UNAVAILABLE')
      if (!control.assertWriterNotPrepared) fail('EXECUTION_BINDING_UNAVAILABLE')
      await control.assertWriterNotPrepared(); id.check(); signal.throwIfAborted()
    }
    await lease()
    const record = await this.asrRecord({ action:'read',task,operationId:reservation.operationId },id,caller,signal)
    const attempt = record?.attempts.find(row=>row.attemptId===record.currentAttemptId)
    if (!record || record.cancelled || !this.writerQuiescent(record,id) || record.ownerKey!==id.ownerKey || record.cwd!==bound.cwd ||
        canonicalJson(record.task)!==canonicalJson(task) || record.operationId!==reservation.operationId ||
        record.render?.workId!==reservation.workId || record.render.version!==reservation.version ||
        record.render.reservationId!==reservation.reservationId || styleSha256(record.selection)!==record.intentDigest ||
        !attempt?.hostAdopted || attempt.stage!=='ADOPTED' || attempt.result?.processSettled!==true ||
        !attempt.evidence || canonicalJson(attempt.evidence)!==canonicalJson(intent.asr)) fail('EXECUTION_BINDING_UNAVAILABLE')
    // Versions created before host-request.json was frozen have no TaskVersion pointer.
    // Inspect only a run's small snapshot, in the output directory frozen by this private ledger.
    const parent = typeof intent.outputDirectory==='string' ? intent.outputDirectory : join(bound.cwd,'media-output')
    this.bindings.assertContentReadPath(parent,{ directory:true })
    if (await realpath(parent)!==parent) fail('SOURCE_CHANGED')
    let matched: { outputRoot:string;snapshot:RenderSnapshot } | undefined
    for (const dir of await readdir(parent,{ withFileTypes:true })) {
      signal.throwIfAborted()
      if (!dir.isDirectory() || !dir.name.startsWith('run-')) continue
      const outputRoot=join(parent,dir.name), file=join(outputRoot,'snapshot.json')
      let bytes: Buffer
      try {
        if (await realpath(outputRoot)!==outputRoot) continue
        const f=await open(file,readFlags)
        try { const st=await f.stat(); if (!st.isFile() || st.size>1024*1024) continue; bytes=await f.readFile() }
        finally { await f.close() }
      } catch (error) { if (['ENOENT','ELOOP'].includes((error as NodeJS.ErrnoException).code??'')) continue; throw error }
      if (!bytes.includes(reservation.reservationId)) continue
      const found=JSON.parse(bytes.toString('utf8')) as RenderSnapshot
      if (found.reservationId!==reservation.reservationId) continue
      if (matched || found.operationId!==reservation.operationId || found.workId!==reservation.workId ||
          found.version!==reservation.version || found.ownerKey!==id.ownerKey || found.sessionId!==task.sessionId || found.taskId!==task.taskId) fail('SNAPSHOT_CHANGED')
      const snapshot = await this.store.readSnapshot(id.ownerKey, () => { id.check() }, {
        version: found.version, snapshotId: found.id, snapshotSha256: found.sha256,
      }, task)
      if (!snapshot || canonicalJson(snapshot) !== canonicalJson(found)
        || snapshot.defaultsRevision !== record.selection.selected.defaultsRevision ||
          canonicalJson(snapshot.sourceBinding)!==canonicalJson(record.selection.sourceBinding)) fail('SNAPSHOT_CHANGED')
      for (const field of ['styles','targets','fonts','rendererIdentity','ingest','dialoguePlan'] as const)
        if (canonicalJson(snapshot[field]??null)!==canonicalJson(intent[field]??null)) fail('SNAPSHOT_CHANGED')
      matched={ outputRoot,snapshot }
    }
    if (!matched || !matched.snapshot.ingest) fail('EXECUTION_BINDING_UNAVAILABLE')
    const { outputRoot,snapshot }=matched
    if (!hasPreFreezeFields(intent)) fail('EXECUTION_BINDING_UNAVAILABLE')
    const state = await this.store.readAuthority(id.ownerKey, () => { id.check() })
    const editing = await this.editing(state, frozenStyles(snapshot.styles, snapshot.targets), snapshot.targets,
      id, undefined, task.sessionId, intent.source.kind, false)
    if (canonicalJson(editing ?? null) !== canonicalJson(intent.editing ?? null)) fail('SOURCE_CHANGED')
    const input:RendererInput={ schemaVersion:1,mode:'final',outputRoot,snapshot,source:intent.source,content:intent.content,
      runtime:intent.runtime,...(editing?{ editing }:{}),...(intent.clip?{ clip:intent.clip }:{}),
      ...(intent.subtitleRevision ? { subtitleRevision: intent.subtitleRevision } : {}),
      ...(intent.subtitleDisplay ? { subtitleDisplay: intent.subtitleDisplay } : {}),
    }
    const access=async(verifyBytes=true)=>{
      await lease()
      if ((await readdir(outputRoot)).some(name=>name!=='snapshot.json')) fail('EXECUTION_BINDING_UNAVAILABLE')
      await this.inputAccess(input,id,undefined,true,verifyBytes); await lease()
    }
    await access()
    return { task,input,source:clone(input.source),content:clone(input.content),sourceBinding:snapshot.sourceBinding,ingest:snapshot.ingest,
      composition: snapshot.composition, access,
      retainInputs: async (retained: Identity) => {
        retained.check()
        await access()
        retained.check()
      },
      proofread: undefined, revisionPlan: undefined,
    }
  }
  private async readWork(bound: BoundVideoExecution, id: Identity, caller: Caller | undefined, control: WorkControl, signal: AbortSignal, cleanMaster: boolean, historicalRead = false, coverOnly = false, explicitCoverSeconds?: number, repairTargets?: Target[], revisionMode?: 'copy' | 'upload' | 'music') {
    if (!bound.receipt) {
      // The original writer record is the authority for a receipt-less version. A version stopped
      // before registration under an older build was never marked FAILED, so the ledger status alone
      // cannot decide; assertFailedWriter below proves the stop against the original operation.
      // A receipt-less version serves its original input read and the original timeline read of a stopped
      // version; every other read stays refused.
      const timelineRead = cleanMaster && historicalRead && !coverOnly
      if (!control.assertFailedWriter || coverOnly || !(timelineRead || !cleanMaster && !historicalRead)) fail('EXECUTION_BINDING_UNAVAILABLE')
      const task=clone(bound.task),state=await this.store.read(id.ownerKey,id.check)
      checkTask(task)
      const entry=state.tasks[taskKey(task)]?.versions.find(v=>v.version===bound.reservation.version)
      if (!entry && bound.ingestMemoTimedOut && control.assertWriterNotPrepared) {
        return this.readPreFreezeWork(bound, id, caller, control, signal)
      }
      if (!entry || entry.receipt || entry.operationId!==bound.reservation.operationId
        || entry.workId!==bound.reservation.workId || entry.reservationId!==bound.reservation.reservationId
        || entry.requestDigest!==bound.requestDigest || !object(bound.snapshot)) fail('EXECUTION_BINDING_UNAVAILABLE')
      const entryPin=canonicalJson(entry),root=entry.outputRoot
      const lease=async()=>{
        id.check();signal.throwIfAborted();await control.assertCurrent();id.check();signal.throwIfAborted()
        if (this.owned(id,task.sessionId).cwd!==bound.cwd || caller && this.owned(id,caller.sessionId).cwd!==bound.cwd) fail('TASK_NOT_OWNED')
        const current=await this.store.read(id.ownerKey,id.check)
        if(canonicalJson(current.tasks[taskKey(task)]?.versions.find(v=>v.version===entry.version)??null)!==entryPin) fail('RENDER_REQUEST_CHANGED')
      }
      const read=async(name:string)=>{
        await lease();const path=join(root,name);this.bindings.assertContentReadPath(path)
        const stat=await lstat(path)
        if(await realpath(path)!==path||!stat.isFile()||stat.size>1024*1024)fail('SOURCE_CHANGED')
        const bytes=await readFile(path,{ flag:readFlags });await lease();return bytes
      }
      const readRequest = async (): Promise<RendererInput> => JSON.parse((await read('host-request.json')).toString('utf8')) as RendererInput
      const input = await readRequest()
      if(input.mode!=='final'||input.outputRoot!==root||dirname(root)!==(input.snapshot.outputDirectory??join(bound.cwd,'media-output'))
        ||this.bindings.requestSha256(input)!==entry.requestSha256
        ||input.snapshot.id!==entry.snapshotId||input.snapshot.sha256!==entry.snapshotSha256
        ||input.snapshot.ownerKey!==id.ownerKey||input.snapshot.sessionId!==task.sessionId||input.snapshot.taskId!==task.taskId
        ||input.snapshot.version!==entry.version||input.snapshot.operationId!==entry.operationId||input.snapshot.workId!==entry.workId
        ||input.snapshot.reservationId!==entry.reservationId||canonicalJson(bound.snapshot.source)!==canonicalJson(input.source))fail('RENDER_REQUEST_CHANGED')
      const { sha256:_sha,...unsigned }=input.snapshot
      if(styleSha256(unsigned)!==input.snapshot.sha256||canonicalJson(JSON.parse((await read('snapshot.json')).toString('utf8')))!==canonicalJson(input.snapshot))fail('SNAPSHOT_CHANGED')
      await control.assertFailedWriter(input);await lease()
      if(input.snapshot.ingest){
        const producer=await this.ingestVerificationContext(input.snapshot.ingest,task,entry.operationId,id,undefined,signal)
        await this.bindings.verifyIngest(input.snapshot.ingest,{ signal,
          historicalProducer:{ rendererIdentity:input.snapshot.rendererIdentity,runtime:input.runtime },...producer,
          assertCurrent:async()=>{await lease();await producer.assertCurrent()},
          assertTick: () => new Promise<void>((resolve) => { id.check(); signal.throwIfAborted(); resolve() }) })
        await producer.assertCurrent()
      }
      const access=async(verifyBytes=true)=>{
        await lease()
        if (this.bindings.requestSha256(await readRequest()) !== entry.requestSha256) fail('RENDER_REQUEST_CHANGED')
        await this.inputAccess(input,id,undefined,true,verifyBytes)
        await lease()
      }
      // The renderer of the stopped run mapped the authored cues onto its own clock; that mapping and the
      // transcript it derived are the original timeline this version can still prove.
      let proofread: WorkProofread | undefined
      if (timelineRead) {
        let rendered: Buffer
        try { rendered = await read('render-result.json') }
        catch (error) {
          if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') fail('TIMELINE_NOT_VERIFIED')
          throw error
        }
        const result = JSON.parse(rendered.toString('utf8')) as {
          editing?: { subtitleMap?: { after?: { word: string; start: number; end: number }[] } }
          artifacts?: { kind: string; role?: string; path: string; sha256: string }[]
        }
        const after = result.editing?.subtitleMap?.after
        const transcripts = (result.artifacts ?? []).filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript')
        if (!Array.isArray(after) || !after.length || after.length > 100000 || !transcripts.length
          || transcripts.some(item => !/^[a-f0-9]{64}$/.test(item.sha256))
          || after.some(word => typeof word.word !== 'string' || !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end < word.start))
          fail('TIMELINE_NOT_VERIFIED')
        for (const item of transcripts) if (sha(await read(item.path)) !== item.sha256) fail('SOURCE_CHANGED')
        proofread = { sourceSha256: input.source.sha256, transcriptSha256s: transcripts.map(item => item.sha256),
          words: after.map((word, wordIndex) => ({ wordIndex, text: word.word, startSeconds: word.start, endSeconds: word.end })) }
      }
      await access()
      return { task,input,source:clone(input.source),content:clone(input.content),
        sourceBinding:input.snapshot.sourceBinding,ingest:input.snapshot.ingest,
        composition:input.snapshot.composition,access,
        retainInputs: async (retained: Identity) => { retained.check(); await access(); retained.check() },
        proofread, revisionPlan: undefined }
    }
    const receipt = clone(bound.receipt), task = clone(bound.task)
    checkTask(task)
    const lease = async (): Promise<void> => {
      id.check(); signal.throwIfAborted(); await control.assertCurrent(); id.check(); signal.throwIfAborted()
      const session = this.owned(id, task.sessionId)
      if (session.cwd !== bound.cwd) fail('TASK_NOT_OWNED')
      if (caller && this.owned(id, caller.sessionId).cwd !== bound.cwd) fail('TASK_NOT_OWNED')
    }
    await lease()
    if (receipt.session_id !== task.sessionId || receipt.task_id !== task.taskId || receipt.version !== bound.reservation.version
      || !isAbsolute(receipt.output_root) || resolve(receipt.output_root) !== receipt.output_root) fail('EXECUTION_BINDING_UNAVAILABLE')
    const outputFile = (path: string): string => {
      if (!safeText(path) || isAbsolute(path) || path.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) fail('SOURCE_NOT_AUTHORIZED')
      const result = resolve(receipt.output_root, path)
      if (!within(receipt.output_root, result)) fail('SOURCE_NOT_AUTHORIZED')
      return result
    }
    const read = async (path: string, limit = 1024 * 1024): Promise<Buffer> => {
      await lease()
      this.bindings.assertContentReadPath(path)
      const stat = await lstat(path)
      if (await realpath(path) !== path || !stat.isFile() || stat.size > limit) fail('SOURCE_CHANGED')
      const bytes = await readFile(path, { flag: readFlags }); await lease()
      if (bytes.length > limit) fail('SOURCE_CHANGED')
      return bytes
    }
    const requestPath = outputFile('host-request.json')
    const requestBytes = await read(requestPath)
    const input = JSON.parse(requestBytes.toString('utf8')) as RendererInput
    const outputDirectory = input.snapshot.outputDirectory ?? join(bound.cwd, 'media-output')
    if (!safeText(outputDirectory) || !isAbsolute(outputDirectory) || resolve(outputDirectory) !== outputDirectory
      || dirname(receipt.output_root) !== outputDirectory) fail('EXECUTION_BINDING_UNAVAILABLE')
    if (this.bindings.requestSha256(input) !== receipt.request_sha256 || input.outputRoot !== receipt.output_root
      || input.snapshot.id !== receipt.snapshot.id || input.snapshot.sha256 !== receipt.snapshot.sha256
      || input.snapshot.version !== bound.reservation.version || input.snapshot.sessionId !== task.sessionId || input.snapshot.taskId !== task.taskId) fail('RENDER_REQUEST_CHANGED')
    if (!object(bound.snapshot) || canonicalJson(bound.snapshot.source) !== canonicalJson(input.source)) fail('RENDER_REQUEST_CHANGED')
    const snapshotBytes = await read(outputFile(receipt.snapshot.path))
    if (sha(snapshotBytes) !== receipt.snapshot.file_sha256 || canonicalJson(JSON.parse(snapshotBytes.toString('utf8'))) !== canonicalJson(input.snapshot)) fail('SNAPSHOT_CHANGED')
    const { sha256: _sha256, ...unsigned } = input.snapshot
    if (styleSha256(unsigned) !== input.snapshot.sha256) fail('SNAPSHOT_CHANGED')
    const coverMappingPins: SourceFile[] = []
    const outputCoverSeconds = async (output: SourceFile): Promise<number | undefined> => {
      if (explicitCoverSeconds !== undefined) return explicitCoverSeconds
      const seconds = input.source.frameSeconds
      if (seconds === undefined) return undefined
      if (!Number.isFinite(seconds) || seconds < 0) fail('COVER_FRAME_REQUIRED')
      if (input.source.path === output.path && input.source.sha256 === output.sha256) return seconds
      const edits = receipt.artifacts.filter(item => item.kind === 'receipt' && item.role === 'editing')
      const [artifact] = edits
      if (!artifact || edits.length !== 1) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
      const path = outputFile(artifact.path)
      if (!bound.artifacts.some(item => item.kind === 'receipt' && item.sha256 === artifact.sha256
        && (item.path === path || item.path === relative(bound.cwd, path)))) fail('SOURCE_NOT_AUTHORIZED')
      const bytes = await read(path, 32 * 1024 * 1024)
      if (sha(bytes) !== artifact.sha256) fail('SOURCE_CHANGED')
      const data: unknown = JSON.parse(bytes.toString('utf8'))
      if (!object(data) || canonicalJson(data.source) !== canonicalJson(input.source)
        || !Array.isArray(data.artifacts) || !data.artifacts.some((item: unknown) => object(item)
        && (item.role === 'final-video' || item.role === 'edited-master')
        && item.sha256 === output.sha256 && typeof item.path === 'string' && outputFile(item.path) === output.path)
        || data.singleFinal && (!object(data.singleFinal) || data.singleFinal.requestSha256 !== receipt.request_sha256)
        || !object(data.comparison) || !object(data.qc) || !object(data.qc.technical)
        || !Array.isArray(data.segments) || !data.segments.length) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
      const rate = (value: unknown): number => {
        if (typeof value !== 'string' || !/^[1-9][0-9]*(?:\/[1-9][0-9]*)?$/.test(value)) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
        const [n, d = '1'] = value.split('/'), result = Number(n) / Number(d)
        if (!Number.isFinite(result) || result <= 0) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
        return result
      }
      const sourceRate = rate(data.comparison.frameRate), outputRate = rate(data.qc.technical.frameRate)
      const speed = object(data.settings) ? data.settings.speed ?? 1 : 1
      if (typeof speed !== 'number' || !Number.isFinite(speed) || speed < .25 || speed > 4
        || speed !== (input.editing?.speed ?? 1) || sourceRate < 1 || sourceRate > 120
        || Math.abs(outputRate - sourceRate * speed) > Number.EPSILON * Math.max(1, sourceRate * speed) * 4) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
      const sourceFrame = Math.ceil(seconds * sourceRate - 1e-8), matches: number[] = []
      let count = 0
      const segments: unknown[] = data.segments
      const frameNumber = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value)
      for (const segment of segments) {
        if (!object(segment)) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
        const { sourceStartFrame:a, sourceEndFrame:b, outputStartFrame:c, outputEndFrame:d } = segment
        if (!frameNumber(a) || !frameNumber(b) || !frameNumber(c) || !frameNumber(d)
          || a < 0 || b <= a || c !== count || d - c !== b - a) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
        if (sourceFrame >= a && sourceFrame < b) matches.push(c + sourceFrame - a)
        count = d
      }
      const [match] = matches
      if (match === undefined || matches.length !== 1 || data.qc.technical.frameCount !== count) fail('COVER_FRAME_NOT_RETAINED')
      coverMappingPins.push({ path, sha256:artifact.sha256 })
      return match / outputRate
    }
    if (coverOnly) {
      if (bound.reservation.status !== 'COMPLETED') fail('VIDEO_NOT_READY')
      const videos = bound.artifacts.filter(item => item.kind === 'video')
      const [video] = videos
      if (videos.length !== 1 || !video) fail('VIDEO_NOT_READY')
      const final = { path:resolve(bound.cwd,video.path),sha256:video.sha256 }
      const declaredPin = (item: Artifact): SourceFile => {
        const path = outputFile(item.path)
        if (!bound.artifacts.some(grant => resolve(bound.cwd,grant.path) === path && grant.sha256 === item.sha256)) fail('SOURCE_NOT_AUTHORIZED')
        return { path,sha256:item.sha256 }
      }
      const coverSource = clone(input.coverSource ?? {})
      const edit = receipt.artifacts.find(a => a.role === 'editing' && a.kind === 'receipt')
      const clean = receipt.artifacts.find(a => a.role === 'clean-cover-frame' && a.kind === 'preview' && a.parentSha256 === input.source.sha256)
      const master = receipt.artifacts.find(a => a.role === 'edited-master' && (a.kind === 'master' || a.kind === 'video'))
      if (edit && revisionMode !== 'copy') {
        coverSource.editing = declaredPin(edit)
        coverSource.originalRequest = { path:requestPath,sha256:sha(requestBytes) }
      }
      if (master && revisionMode !== 'copy') {
        coverSource.master = declaredPin(master)
        delete coverSource.originalRequest
      }
      if (clean && revisionMode !== 'copy') coverSource.image = declaredPin(clean)
      // A legacy subtitle pass with no intervening edit uses its original clean input on the output clock.
      const uneditedSource = !input.coverSource && !edit && !master && !input.editing && !input.clip && input.source.kind === 'video'
        && input.source.path !== final.path && input.source.sha256 !== final.sha256 && input.snapshot.targets.some(t => t.kind === 'subtitle')
      if (uneditedSource && revisionMode !== 'copy') {
        coverSource.master = { path:input.source.path,sha256:input.source.sha256 }
        coverSource.originalRequest = { path:requestPath,sha256:sha(requestBytes) }
      }
      if (explicitCoverSeconds !== undefined) delete coverSource.image
      else if (!revisionMode && input.coverSource && !input.coverSource.image && !input.reusedCovers
        && !input.content.editedCover && receipt.facts?.rendererResult) {
        const result = await this.evidenceJson({ ...receipt.facts.rendererResult,path:outputFile(receipt.facts.rendererResult.path) },id)
        if (result.requestSha256 !== receipt.request_sha256) fail('RENDER_REQUEST_CHANGED')
        if (object(result.cleanCoverFrame) && result.cleanCoverFrame.path === 'source-frame.png' && typeof result.cleanCoverFrame.sha256 === 'string')
          coverSource.image = { path:outputFile('source-frame.png'),sha256:result.cleanCoverFrame.sha256 }
      }
      // Copy changes and uploaded cover pixels do not select a new video frame.
      const savedFrame = receipt.editing && 'cleanCoverFrame' in receipt.editing ? receipt.editing.cleanCoverFrame : undefined
      const selection = object(savedFrame) ? savedFrame.selection : undefined
      let frameSeconds: number | undefined
      if (uneditedSource || input.source.path === final.path && input.source.sha256 === final.sha256) {
        frameSeconds = explicitCoverSeconds ?? input.source.frameSeconds
      } else if (revisionMode) {
        frameSeconds = object(selection) && typeof selection.outputSeconds === 'number' ? selection.outputSeconds : undefined
      } else {
        frameSeconds = await outputCoverSeconds(final)
      }
      const subtitlePins = object(bound.snapshot) && Array.isArray(bound.snapshot.subtitleCoverPins)
        ? bound.snapshot.subtitleCoverPins as NonNullable<RendererInput['reusedCovers']> : undefined
      const reusedCovers = revisionMode !== 'copy' ? undefined : clone([...(subtitlePins ?? input.reusedCovers ?? []), ...receipt.artifacts.filter(a => a.kind === 'cover').map((a) => {
        if (!a.platform || !a.orientation) fail('COVER_VERSION_BINDING_INVALID')
        return { ...declaredPin(a),platform:a.platform,orientation:a.orientation,snapshotSha256:receipt.snapshot.sha256 }
      })])
      // Older cover-only versions kept only the publication video. Follow their actual redo link.
      const baseVersion = receipt.redo_of_version
      const needsBaseFrame = !revisionMode && !coverSource.image
        && ((!coverSource.master && !coverSource.editing) || (input.reusedCovers && explicitCoverSeconds === undefined))
      if (needsBaseFrame && control.readBase && typeof baseVersion === 'number' && baseVersion > 0 && baseVersion < receipt.version
        && input.snapshot.targets.every(t=>t.kind==='cover') && input.source.path === final.path && input.source.sha256 === final.sha256) {
        const prior = await control.readBase(baseVersion)
        if (prior.reservation.workId !== bound.reservation.workId || prior.reservation.version !== baseVersion || canonicalJson(prior.task) !== canonicalJson(task)) fail('EXECUTION_BINDING_UNAVAILABLE')
        const selected: { source: RendererInput['source'];coverSource?: RendererInput['coverSource'] } =
          await this.readWork(prior,id,caller,control,signal,false,false,true,input.reusedCovers ? explicitCoverSeconds : frameSeconds)
        if (selected.source.path !== final.path || selected.source.sha256 !== final.sha256) fail('COVER_VERSION_BINDING_INVALID')
        Object.assign(coverSource,selected.coverSource)
        frameSeconds ??= selected.source.frameSeconds
      }
      const source = { ...final, kind:'video' as const, ...(frameSeconds === undefined ? {} : { frameSeconds }) }
      const pins = [source,...coverMappingPins,...(reusedCovers ?? [])]
      if (!revisionMode) {
        const pin = coverSource.image ?? coverSource.master ?? coverSource.editing
        if (!pin) fail('COVER_FRAME_MAPPING_UNAVAILABLE')
        pins.push(pin)
      }
      const access = async (verifyBytes = true): Promise<void> => {
        await lease()
        if (verifyBytes) {
          for (const pin of pins) await pinnedFile(pin, true)
        }
        await lease()
      }
      await access()
      const content: RendererInput['content'] = { ...(input.content.title === undefined ? {} : { title:input.content.title }), ...(input.content.subtitle === undefined ? {} : { subtitle:input.content.subtitle }), ...(input.content.platformCopy === undefined ? {} : { platformCopy:clone(input.content.platformCopy) }), ...(input.content.wechatTitleDraft ? { wechatTitleDraft:true } : {}) }
      return { task, input, source, content, coverSource, reusedCovers,
        sourceBinding: { sessionId:task.sessionId }, ingest: undefined, composition: undefined,
        access, retainInputs: async (retained: Identity): Promise<void> => {retained.check(); await access(); retained.check()},
        proofread: undefined, revisionPlan: undefined }
    }
    const singleFinal = artifactsHaveSingleFinal(receipt.artifacts)
    const checkEditing = singleFinal && (cleanMaster || input.subtitleRevision != null
      || input.snapshot.dialoguePlan != null || !!input.snapshot.cueEdits?.length)
    let sourceCaps = await this.inputAccess(input, id, undefined, checkEditing)
    let retainedSourceCheck: (() => void) | undefined
    const sourceAccess = async (): Promise<void> => {
      await lease()
      if (retainedSourceCheck) { retainedSourceCheck(); return }
      await this.inputAccess(input, id, undefined, checkEditing, false, sourceCaps); await lease()
    }
    await sourceAccess()
    // Match verifyInput: full authority at pass boundaries, synchronous identity/cancellation per MiB.
    const sourceTick = () => new Promise<void>((resolve) => { id.check(); signal.throwIfAborted(); resolve() })
    if (input.snapshot.composition) await this.bindings.verifyComposition(
      input.snapshot.composition,
      { signal,assertCurrent:sourceAccess,assertTick:sourceTick },
    )
    if (input.snapshot.ingest) {
      const producer = await this.ingestVerificationContext(
        input.snapshot.ingest,
        task,
        receipt.facts?.asr?.operationId ?? input.snapshot.operationId,
        id,
        undefined,
        signal,
      )
      await this.bindings.verifyIngest(input.snapshot.ingest, { signal, assertTick: sourceTick,
        historicalProducer: producer.historicalProducer ?? await this.archivedIngestProducer(bound, input, task, id, control),
        assertCurrent: async () => { await sourceAccess(); await producer.assertCurrent() } })
      await producer.assertCurrent()
    }
    const artifactPin = async (artifact: Artifact): Promise<SourceFile> => {
      const path = outputFile(artifact.path), grant = bound.artifacts.find(item => item.sha256 === artifact.sha256
        && (item.path === path || within(bound.cwd, path) && item.path === relative(bound.cwd, path)))
      if (!grant) fail('SOURCE_NOT_AUTHORIZED')
      if (artifact.kind === 'transcript' || artifact.kind === 'audio') this.bindings.assertContentReadPath(path)
      if (artifact.kind === 'transcript' && (await lstat(path)).size > 1024 * 1024) fail('TRANSCRIPT_TOO_LARGE')
      const pin = { path, sha256: artifact.sha256 }; await pinnedFile(pin); await sourceAccess(); return pin
    }
    let source = clone(input.source), content = clone(input.content)
    let ingest = input.snapshot.ingest ? clone(input.snapshot.ingest) : undefined
    let sourceBinding = input.snapshot.sourceBinding
    let pureRevision: SubtitleRevision | undefined
    let revisionPlan: { cues?: TimedCue[]; editing: RendererEditing | null; wordIndices: number[]; replacements: SubtitleRevision['replacements']; proofread: WorkProofread; segments: object[] | null } | undefined
    if (singleFinal && checkEditing) {
      if (input.source.kind !== 'video' || (!input.content.subtitleCues?.length && (!input.content.wav || !input.content.transcripts?.length))
        || !receipt.artifacts.some(item => item.kind === 'receipt' && item.role === 'editing')) fail('REVISION_ORIGINAL_MASTER_REQUIRED')
      for (const artifact of receipt.artifacts) await artifactPin(artifact)
      let commands: unknown
      const resultPin = receipt.facts?.rendererResult
      if (resultPin) {
        if (resultPin.path !== 'render-result.json') fail('INVALID_RENDER_EVIDENCE')
        const original = await this.evidenceJson({ ...resultPin, path: resolve(input.outputRoot, resultPin.path) }, id)
        if (original.status !== 'RENDERED_LOCAL' || original.requestSha256 !== receipt.request_sha256
          || original.requestSha256 !== this.bindings.requestSha256(input) || original.snapshotId !== input.snapshot.id
          || original.snapshotSha256 !== input.snapshot.sha256 || original.sourceSha256 !== input.source.sha256
          || canonicalJson(original.artifacts) !== canonicalJson(receipt.artifacts)) fail('INVALID_RENDER_EVIDENCE')
        commands = original.commands
      }
      const data = await this.verifyArtifacts(receipt.artifacts, input, input.snapshot.targets, id, commands)
      const mapping = data?.subtitleMap
      if (!object(mapping) || !Array.isArray(mapping.after) || !Array.isArray(mapping.wordIndices)) fail('TRANSCRIPT_NOT_AVAILABLE')
      const finalVideo = receipt.artifacts.find(item => item.kind === 'video' && item.role === 'final-video')
      const integrated = data?.integratedSubtitle
      const cues = object(integrated) && Array.isArray(integrated.cues) && input.subtitleDisplay?.basis==='TRANSCRIPT_WORDS'
        && mapping.after.length===mapping.wordIndices.length && integrated.cues.every(
        c=>object(c)&&object(c.display)&&Array.isArray(c.display.sourceIndices),
      )
        ? integrated.cues as TimedCue[] : undefined
      revisionPlan = { ...(cues ? { cues } : {}), editing: input.editing ? clone(input.editing) : null,
        segments: Array.isArray(data?.segments) ? (data.segments as object[]) : null,
        wordIndices: clone(mapping.wordIndices) as number[],
        replacements: clone(input.subtitleRevision?.replacements ?? []),
        proofread: { sourceSha256: input.source.sha256,
          ...(finalVideo === undefined ? {} : { playbackSha256: finalVideo.sha256 }),
          transcriptSha256s: receipt.artifacts.filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript').map(item => item.sha256),
          words: (mapping.after as { word: string; start: number; end: number }[]).map((word, wordIndex) =>
            ({ wordIndex, text: word.word, startSeconds: word.start, endSeconds: word.end })) } }
    } else if (revisionMode !== 'music' && (cleanMaster || input.subtitleRevision != null && input.editing == null && input.clip == null)) {
      const masters = receipt.artifacts.filter(item => ['master', 'video'].includes(item.kind) && item.role === 'edited-master')
      if (masters.length > 1) fail('MASTER_NOT_AVAILABLE')
      const [masterArtifact] = masters
      if (masterArtifact) {
        const master = await artifactPin(masterArtifact)
        // Proofreading and subtitle-only revisions or repairs never consume the cover; any cover use still maps the frame exactly.
        // A repair's own requested targets decide; otherwise the frozen snapshot targets do.
        const consumesCover = (Array.isArray(repairTargets) ? repairTargets : input.snapshot.targets).some((target: Target | null | undefined) => target?.kind === 'cover')
        const frameSeconds = historicalRead || !consumesCover ? undefined : await outputCoverSeconds(master)
        source = { ...master, kind: 'video', ...(frameSeconds === undefined ? {} : { frameSeconds }) }; ingest = undefined; sourceBinding = { sessionId: task.sessionId }
        const transcripts = receipt.artifacts.filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript')
        const wavs = receipt.artifacts.filter(item => item.kind === 'audio' && item.role === 'edited-analysis')
        const [wav] = wavs
        if (!transcripts.length || transcripts.length > 64 || wavs.length !== 1 || !wav) fail('TRANSCRIPT_NOT_AVAILABLE')
        const refs: SourceFile[] = []
        for (const artifact of transcripts) refs.push(await artifactPin(artifact))
        content = { ...content, transcripts: refs, wav: await artifactPin(wav) }
      } else {
        if (input.editing || input.clip || input.source.kind !== 'video') fail('MASTER_NOT_AVAILABLE')
        if (input.subtitleRevision) {
          exact(input.subtitleRevision, ['originalMaster', 'baseTranscriptRefs', 'replacements'])
          if (canonicalJson(input.subtitleRevision.originalMaster) !== canonicalJson(
            { path: input.source.path, sha256: input.source.sha256 },
          )
            || canonicalJson(input.subtitleRevision.baseTranscriptRefs) !== canonicalJson(input.content.transcripts)) fail('REVISION_ORIGINAL_MASTER_REQUIRED')
          const mapped = receipt.artifacts.filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript')
          if (!input.content.transcripts?.length || input.content.transcripts.length > 64
            || mapped.length !== input.content.transcripts.length
            || mapped.some((item, index) => item.path !== `subtitle-revision/transcript-${String(index).padStart(3, '0')}.json`)
            || receipt.artifacts.some(item => item.role === 'edited-analysis')) fail('TRANSCRIPT_NOT_AVAILABLE')
          const refs: SourceFile[] = []
          for (const artifact of mapped) refs.push(await artifactPin(artifact))
          content = { ...content, transcripts: refs }
          pureRevision = input.subtitleRevision
        }
      }
      if (!content.transcripts?.length || content.transcripts.length > 64 || !content.wav) fail('TRANSCRIPT_NOT_AVAILABLE')
    }
    const access = async (verifyBytes = true): Promise<void> => {
      if (verifyBytes) sourceCaps = await this.inputAccess(input, id, undefined, checkEditing)
      await sourceAccess()
      if (verifyBytes) for (const pin of [input.source, source, ...coverMappingPins]) { await pinnedFile(pin, true); await lease() }
      if (verifyBytes) for (const pin of [
        ...(content.transcripts ?? []),
        ...(content.wav ? [content.wav] : []),
      ]) { await this.pinnedContentFile(pin); await lease() }
      if (verifyBytes) await sourceAccess()
    }
    // A clean-master revision still depends on the original input's current grants.
    const retainInputs = async (retained: Identity): Promise<void> => {
      await lease(); retained.check()
      await this.inputAccess(input, retained, undefined, checkEditing, false, sourceCaps)
      await lease(); retained.check()
      retainedSourceCheck = retained.check
    }
    await access()
    const readWords = (data: RendererInput['content']) => this.readTranscriptWords(data.transcripts,data.wav,read,sourceAccess)
    let proofread: WorkProofread | undefined
    if (cleanMaster || pureRevision || revisionPlan) {
      const current = revisionPlan && content.subtitleCues?.length ? {
        words: revisionPlan.proofread.words,
        documents: [],
      } : await readWords(content)
      if (pureRevision) {
        const base = await readWords(input.content)
        const changes = pureRevision.replacements
        if (!Array.isArray(changes) || !changes.length || changes.length > 1000) fail('TRANSCRIPT_INVALID')
        const replacements = new Map<number, string>()
        for (const change of changes) {
          exact(change, ['wordIndex', 'text'])
          if (!Number.isSafeInteger(change.wordIndex) || change.wordIndex < 0 || change.wordIndex >= base.words.length
            || replacements.has(change.wordIndex) || typeof change.text !== 'string' || !change.text.trim()
            || Array.from(change.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(change.text)) fail('TRANSCRIPT_INVALID')
          replacements.set(change.wordIndex, change.text)
        }
        const expected = clone(base.documents)
        let wordIndex = 0
        for (const transcript of expected) {
          const words = transcript.words as Record<string, unknown>[]
          for (const word of words) { word.word = replacements.get(wordIndex) ?? word.word; wordIndex++ }
          let offset = 0
          for (const segment of (transcript.segments ?? []) as Record<string, unknown>[]) {
            const length = (segment.words as unknown[]).length
            segment.words = words.slice(offset, offset + length)
            if (Object.hasOwn(segment, 'text')) segment.text = (segment.words as Record<string, unknown>[]).map(word => word.word).join('')
            offset += length
          }
          if (Object.hasOwn(transcript, 'text')) transcript.text = words.map(word => word.word).join('')
          Object.assign(transcript, { [subtitleEvidenceSourceField]: 'LOCAL_SUBTITLE_TEXT_REVISION_NOT_NEW_ASR', asr_accuracy: 'UNVERIFIED',
            original_transcripts: clone(input.content.transcripts), text_revision: clone(input.subtitleRevision) })
        }
        if (canonicalJson(current.documents) !== canonicalJson(expected)) fail('TRANSCRIPT_REVISION_MISMATCH')
      }
      proofread = revisionPlan?.proofread ?? {
        sourceSha256: source.sha256,
        transcriptSha256s: content.transcripts?.map(ref => ref.sha256) ?? fail('TRANSCRIPT_NOT_AVAILABLE'),
        words: current.words,
      }
    }
    await access()
    const composition = ingest && canonicalJson(source) === canonicalJson(input.source) ? input.snapshot.composition : undefined
    return { task, input, source, content, sourceBinding, ingest, composition, access, retainInputs, proofread, revisionPlan }
  }
  private async perform(
    request: VideoSettingsRequest | null | undefined,
    caller?: Caller,
    signal?: AbortSignal,
    restoreCoverFrameAdmission: boolean = false,
  ): Promise<VideoSettingsResponse> {
    let id: Identity | undefined
    let dispatched = false
    let releaseDialogue: (() => void) | undefined
    try {
      const identityStarted=performance.now()
      const wire: Record<string, unknown> | undefined = object(request) ? request : undefined
      id = this.identity(wire?.action === 'readGenerationConcurrency' || wire?.action === 'saveGenerationConcurrency')
      if (restoreCoverFrameAdmission) id.restoreCoverFrameAdmission = true
      recordPerformance('identity',performance.now()-identityStarted)
      if (caller) this.owned(id, caller.sessionId)
      // Identity wins over shape errors; schema validation runs before any action dispatch.
      if (wire && wire.action !== 'read' && wire.action !== 'readIdentity' && !id.generation && wire.ownerEpoch !== undefined && wire.ownerEpoch !== id.ownerEpoch) fail('MEMBER_CHANGED')
      // lockedDialogue stays outside the public schema. Only the pin the Host generation binding issued for this
      // owner, task and source is accepted; the rest of the request is validated as any other render. The issue is
      // released when this render settles.
      if (object(request) && request.action === 'render' && request.lockedDialogue !== undefined) {
        releaseDialogue = await this.bindings.assertGenerationDialogue(request, caller)
        const { lockedDialogue: _issued, ...rest } = request
        validateRequest(rest, caller?.tool)
      } else {
        validateRequest(request, caller?.tool)
      }
      const expected: Record<VideoSettingsRequest['action'], string[]> = {
        readGenerationConcurrency: [], saveGenerationConcurrency: ['maxConcurrent', 'expectedRevision'],
        readPreparation: ['task', 'operationId', 'selectionOffset'], prepareSelectionFrames: ['task', 'operationId', 'expectedAttemptId', 'timestamps'], retryPreparation: ['task', 'operationId', 'expectedAttemptId'], cancelPreparation: ['task', 'operationId', 'expectedAttemptId'],
        readIdentity: ['traceId'], read: ['draftId', 'sessionId', 'includePersistenceBinding', 'projection', 'traceId'], ensureTask: [], openDraft: ['target', 'scope', 'task', 'contextSessionId'], patchDraft: ['ref', 'patch'], resetDraft: ['ref'], copyStyle: ['ref', 'targets'],
        preview: ['ref', 'content', 'source', 'clip'], saveDefault: ['ref', 'expectedRevision', 'previewId'], applyTask: ['ref', 'task', 'previewId'], render: ['task', 'draftRefs', 'targets', 'content', 'source', 'redoOfVersion', 'operationId', 'outputDirectory', 'asrLanguage', 'clip', 'sourceTracks', 'sourcePlan', 'selectionSources', 'selectionGoal', 'selectionPlan', 'lockedDialogue', 'dialogueReview', 'continuation', 'writerContinuation', 'recoveryOnly', 'sourceCopy'],
        artifact: ['previewId', 'artifactPath'], bindSource: ['sessionId', 'receiptId', 'frameSeconds'], bindAudioSource: ['sessionId', 'receiptId', 'source'], inspectPlan: ['ref', 'sessionId'], bindContext: ['ref', 'sessionId'],
      }
      if (!object(request) || !Object.hasOwn(expected, request.action)) fail('INVALID_REQUEST')
      exact(request, ['action', ...(['read', 'readIdentity'].includes(request.action) ? [] : ['ownerEpoch']), ...expected[request.action]])
      if (request.action === 'render' && request.asrLanguage !== undefined
        && (typeof request.asrLanguage !== 'string' || !/^(auto|[a-z]{2,3})$/.test(request.asrLanguage))) fail('ASR_LANGUAGE_UNSUPPORTED')
      if (request.action === 'read' && request.includePersistenceBinding !== undefined) {
        if (wire?.includePersistenceBinding !== true) fail('INVALID_REQUEST')
        if (caller) fail('PERSISTENCE_BINDING_UI_ONLY')
        if (request.draftId !== undefined || request.sessionId !== undefined) fail('INVALID_REQUEST')
      }
      if (request.action !== 'read' && request.action !== 'readIdentity' && !id.generation && request.ownerEpoch !== id.ownerEpoch) fail('MEMBER_CHANGED')
      if (caller) this.owned(id, caller.sessionId)
      const operationSignal = signal ? AbortSignal.any([signal, this.controller.signal]) : this.controller.signal
      operationSignal.throwIfAborted()
      if (request.action === 'readIdentity') {
        id.check(); operationSignal.throwIfAborted()
        return { ok: true, action: 'readIdentity', ownerKey: id.ownerKey, ownerEpoch: id.ownerEpoch }
      }
      dispatched = true
      const payload = await this.dispatch(request, id, caller, operationSignal)
      id.check(); operationSignal.throwIfAborted()
      if (payload.action === 'read') return { ok: true, ownerKey: id.ownerKey, ownerEpoch: id.ownerEpoch, defaultsRevision: styleSha256(payload.styles), ...payload }
      const state = await this.store.read(id.ownerKey, id.check); id.check(); operationSignal.throwIfAborted()
      if ('generationConcurrency' in payload && memberGenerationConcurrency(state).revision !== payload.generationConcurrency.revision) fail('GENERATION_CONCURRENCY_CONFLICT')
      return { ok: true, ownerKey: id.ownerKey, ownerEpoch: id.ownerEpoch, defaultsRevision: 'styles' in payload ? styleSha256(payload.styles) : memberDefaults(state).revision, ...payload }
    } catch (error) {
      const action = object(request) ? request.action : undefined
      const operationId = object(request) && 'operationId' in request ? request.operationId : undefined
      const failure = error instanceof Error ? error : undefined
      const preMedia = failure && this.preMediaRejections.get(failure)
      const selectionRejected = failure && this.selectionInputRejections.has(failure)
      const context = safeValidationContext({ code:'INVALID_REQUEST',stage:action,operationId,
        execution:{ state:!dispatched || preMedia ? 'NOT_STARTED' : 'UNKNOWN' } })
      if (selectionRejected) context.execution = { state:'NOT_STARTED' }
      const reason = safeError(error, !dispatched || action === 'patchDraft')
      if (preMedia) {
        context.preMediaRejection = preMedia
        context.retryable = false
        context.hint = '本次媒体处理尚未开始。修正原因后，沿原任务和原操作继续。'
      } else if (action === 'render' && failure && 'workerFailure' in failure && failure.workerFailure === true
        && (reason.code === 'EDIT_INGEST_CLOCK_INVALID' || reason.code === 'EDIT_INGEST_AUDIO_COPY_UNSUPPORTED')) {
        context.stage = 'ingest.response'
        context.hint = '本次素材导入已失败，成片渲染尚未开始。沿原任务查询此操作的导入记录。'
      }
      if (failure && reason.code === 'SELECTION_PREPARATION_CHANGED' && 'field' in failure && typeof failure.field === 'string') context.field = failure.field
      return { ok: false, action: action !== undefined && requestActions.includes(action) ? action : 'read',
        error: { ...reason, ...context }, ...(error instanceof Rejected && error.draft ? { draft: error.draft } : {}),
        ...(error instanceof Rejected && error.current ? { current: error.current } : {}) }
    } finally {
      releaseDialogue?.()
    }
  }
  private async dispatch(request: VideoSettingsRequest, id: Identity, caller: Caller | undefined, signal: AbortSignal): Promise<Payload> {
    if (request.action === 'readGenerationConcurrency' || request.action === 'saveGenerationConcurrency') {
      if (caller) fail('GENERATION_CONCURRENCY_UI_ONLY')
      const check = (): void => { id.check(); signal.throwIfAborted() }
      const view = (state: VideoSettingsState): Payload => ({ action: request.action,
        generationConcurrency: { ...memberGenerationConcurrency(state), ownerEpoch: id.ownerEpoch,
          effectiveMaxConcurrent: memberGenerationConcurrency(state).maxConcurrent, verifiedProviderLimit: null } })
      if (request.action === 'readGenerationConcurrency') {
        const state = await this.store.read(id.ownerKey, check); check(); return view(state)
      }
      if (!validGenerationConcurrency(request.maxConcurrent) || !/^[a-f0-9]{64}$/.test(request.expectedRevision)) fail('INVALID_REQUEST')
      return this.store.update(id.ownerKey, check, (state) => {
        check()
        const current = memberGenerationConcurrency(state)
        if (current.revision !== request.expectedRevision) fail('GENERATION_CONCURRENCY_CONFLICT')
        if (current.maxConcurrent !== request.maxConcurrent) state.generationConcurrency = {
          maxConcurrent: request.maxConcurrent,
          revision: styleSha256({ previous: current.revision, maxConcurrent: request.maxConcurrent }) }
        return view(state)
      })
    }
    if (request.action === 'readPreparation') {
      const result = await this.preparationAction(request,id,caller,signal)
      if (result.action !== 'readPreparation' || !this.bindings.readRenderOperation) return result
      const operationId=result.preparation?.operationId??request.operationId
      const operation=await this.bindings.readRenderOperation({ task:request.task,operationId },id.captured,caller,signal)
      id.check(); signal.throwIfAborted()
      const render=result.preparation?.render
      if (render && (!operation || operation.workId!==render.workId || operation.version!==render.version)) fail('EXECUTION_BINDING_CHANGED')
      return operation ? { ...result,operation } : result
    }
    if (request.action === 'prepareSelectionFrames' || request.action === 'retryPreparation' || request.action === 'cancelPreparation') return this.preparationAction(request, id, caller, signal)
    if (request.action === 'ensureTask') {
      if (!caller || !safeText(caller.callId)) fail('TASK_CREATION_TOOL_REQUIRED')
      const callId = caller.callId, session = this.owned(id, caller.sessionId), cwd = session.cwd
      const projectionKey = (value: OwnedSession) => canonicalJson(
        [value.currentTask, ...(value.currentTaskFallback === undefined ? [] : [value.currentTaskFallback])],
      )
      const projection = projectionKey(session)
      const check = (): void => {
        id.check(); signal.throwIfAborted()
        const current = this.owned(id, caller.sessionId)
        if (current.cwd !== cwd) fail('TASK_WORKSPACE_CHANGED')
        if (projectionKey(current) !== projection) fail('TASK_BINDING_CONFLICT')
      }
      const state = await this.store.read(id.ownerKey, check); check()
      const current = this.currentTask(state, id, session)
      if (current) return { action: 'ensureTask', currentTask: current, created: false }
      return this.store.update(id.ownerKey, check, async (state) => {
        const current = this.currentTask(state, id, this.owned(id, caller.sessionId))
        if (current) return { action: 'ensureTask', currentTask: current, created: false }
        const task = { sessionId: session.id, taskId: `local-${sha(JSON.stringify([id.ownerKey, session.id, callId])).slice(0, 24)}` }
        // An existing unissued record must not become authority for a new session binding.
        if (state.tasks[taskKey(task)]) fail('TASK_BINDING_CONFLICT')
        const registered = await this.task(state, id, task, caller); check()
        registered.issued = { callId, cwd }
        return { action: 'ensureTask', currentTask: clone(task), created: true }
      })
    }
    if (request.action === 'read') {
      const includePersistenceBinding = request.includePersistenceBinding === true
      const state = await this.store.read(id.ownerKey, id.check)
      const full = request.projection === undefined
      const caps = full || request.projection === 'capabilities' ? await this.bindings.capabilities({ signal })
        : request.projection === 'fonts' ? { ...await (this.bindings.fontCatalog?.({ signal }) ?? this.bindings.capabilities({ signal })),samples:[],sampleAvailability:{ status:'UNKNOWN' as const,code:null } } : undefined; id.check()
      const generationReadiness = (full || request.projection === 'generation') && this.bindings.generationReadiness
        ? await this.bindings.generationReadiness(id.captured, { signal }) : undefined
      id.check(); signal.throwIfAborted()
      const sessionId = caller?.sessionId ?? request.sessionId
      const session = sessionId ? this.owned(id, sessionId) : undefined
      let preparations: AsrPreparationView[] | undefined
      if ((full || request.projection === 'preparations') && session && this.bindings.asrPreparation) {
        const records = await this.bindings.asrPreparation({ action: 'list', sessionId: session.id }, id.captured, caller, signal)
        id.check(); this.owned(id, session.id)
        if (!Array.isArray(records) || records.length > 50) fail('ASR_PREPARATION_CORRUPT')
        preparations = records.map((record) => {
          const view = this.preparationView(record, undefined, !this.asrOperations.has(this.asrKey(id, record.task, record.operationId)))
          if (view.status === 'PREPARING' && !this.asrOperations.has(this.asrKey(id, record.task, record.operationId))) {
            view.status = 'UNKNOWN'; view.errorCode = 'ASR_RESULT_QUERY_REQUIRED'
          }
          return view
        })
      }
      const draftId = request.draftId ?? (sessionId ? state.draftBindings[sessionId] : undefined)
      const draft = draftId ? state.drafts[draftId] : undefined
      if (caller && draft && !state.draftGrants?.[caller.sessionId]?.includes(draft.draftId)) fail('DRAFT_NOT_OWNED')
      const currentTask = session ? this.currentTask(state, id, this.owned(id, session.id)) : null
      let taskBaseline: { status: 'creation' | 'execution' | 'adoption' | 'migration-required'; revision?: string } | undefined
      if (full && currentTask) {
        checkTask(currentTask); this.owned(id, currentTask.sessionId)
        const task = state.tasks[taskKey(currentTask)] ?? { task: currentTask, overrides: {}, versions: [] }
        try { const base = await this.taskStyles(task, id, caller); taskBaseline = { status: base.source, revision: base.revision } }
        catch (error) {
          if (!(error instanceof Error) || !('code' in error) || !['TASK_BASELINE_MIGRATION_REQUIRED','TASK_HISTORY_UNAVAILABLE','HISTORY_UNAVAILABLE','SNAPSHOT_CHANGED'].includes(String(error.code))) throw error
          taskBaseline = { status: 'migration-required' }
        }
      }
      return { action: 'read', features:{ perSourceSelection:1 }, ...(generationReadiness ? { generationReadiness } : {}), ...(preparations ? { preparations } : {}), styles: memberDefaults(state).styles, fonts: resolvedFontCatalog(caps?.fonts ?? []).map(({ fontId, family, style, faceIndex, available, reason, label, chineseRecommended, glyphSample, glyphCheck, missingGlyphs }) => ({ fontId, family, style, faceIndex, ...(label !== undefined ? { label } : {}), chineseRecommended: chineseRecommended === true, glyphSample: glyphSample ?? '', glyphCheck: glyphCheck ?? 'UNVERIFIED', missingGlyphs: missingGlyphs ?? [], available: typeof available !== 'boolean' || available, ...(reason ? { reason } : {}) })),
        platforms: Object.keys(state.styles.covers).map(platform => ({ id: platform, label: ({ douyin: '抖音', wechat_channels: '微信视频号', kuaishou: '快手' } as Record<string, string>)[platform] ?? platform, covers: { vertical: { production: true, upload: ['douyin', 'wechat_channels', 'kuaishou'].includes(platform) }, horizontal: { production: true, upload: platform === 'douyin' } } })),
        sampleAvailability: caps ? (caps.sampleAvailability ?? { status: 'UNAVAILABLE', code: 'ARK_SAMPLE_SOURCE_UNVERIFIED' }) : { status: 'UNKNOWN', code: null }, limits: caps?.limits ?? {}, samples: (caps?.samples ?? []).map(sample => ({ sampleId: sample.sampleId, label: sample.label, kind: sample.source.kind, provenance: sample.provenance ?? 'UNVERIFIED' })), ...(draft ? { draft } : {}), currentTask, ...(taskBaseline ? { taskBaseline } : {}),
        ...(includePersistenceBinding ? { persistenceBinding: { root: this.store.root } } : {}) }
    }
    if (request.action === 'bindAudioSource' && request.source !== undefined) {
      if (request.receiptId !== undefined) fail('INVALID_SOURCE')
      if (!caller || caller.sessionId !== request.sessionId) fail('SOURCE_NOT_AUTHORIZED')
      this.owned(id, request.sessionId)
      exact(request.source, ['path', 'sha256'])
      if (!['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg'].includes(extname(request.source.path).toLowerCase())) fail('INVALID_SOURCE')
      await this.pinnedContentFile(request.source); id.check(); this.owned(id, request.sessionId)
      const source = { ...request.source, sessionId: request.sessionId, kind: 'audio' as const, scope: 'session' as const }
      // A repeated bind after a lost response reuses the same verified session file.
      const sourceId = await this.store.update(id.ownerKey, id.check, (state) => {
        const existing = Object.entries(state.sources).find(([, value]) => value.scope === 'session' && !value.receiptId
          && value.sessionId === source.sessionId && value.kind === 'audio' && value.path === source.path && value.sha256 === source.sha256)
        if (existing) return existing[0]
        const key = randomUUID(); state.sources[key] = source; return key
      })
      return { action: request.action, source: { sourceId, sha256: source.sha256, kind: source.kind } }
    }
    if (request.action === 'bindSource' || request.action === 'bindAudioSource') {
      if (caller) fail('SOURCE_UPLOAD_UI_ONLY')
      this.owned(id, request.sessionId)
      const receiptId=request.receiptId
      if (!safeText(receiptId)) fail('INVALID_SOURCE')
      const file = await this.bindings.resolveUpload(request.sessionId, receiptId); id.check(); await pinnedFile(file); id.check()
      const sourceId = randomUUID(), kind = file.kind
      if ((request.action === 'bindAudioSource') !== (kind === 'audio')) fail('INVALID_SOURCE')
      const frameSeconds = request.action === 'bindSource' ? request.frameSeconds : undefined
      this.frame(frameSeconds)
      this.owned(id, request.sessionId)
      await this.store.update(id.ownerKey, id.check, (state) => { state.sources[sourceId] = { sessionId: request.sessionId, path: file.path, sha256: file.sha256, kind, receiptId, scope: 'session' } })
      return {
        action: request.action,
        source: { sourceId, sha256: file.sha256, kind, ...(frameSeconds === undefined ? {} : { frameSeconds }) },
      }
    }
    if (request.action === 'bindContext') {
      if (caller) fail('CONTEXT_UI_ONLY')
      this.owned(id, request.sessionId)
      const result = await this.store.update(id.ownerKey, id.check, (state) => {
        if (request.ref === null) {
          Reflect.deleteProperty(state.draftBindings, request.sessionId)
          if (state.draftGrants) Reflect.deleteProperty(state.draftGrants, request.sessionId)
          return { context: null }
        }
        const draft = this.draft(state, request.ref)
        this.grant(state, request.sessionId, draft.draftId)
        state.draftBindings[request.sessionId] = draft.draftId
        const context: VideoSettingsContext = { kind: 'video-settings-context.v1', draftId: draft.draftId, draftVersion: draft.version, target: draft.target, scope: draft.scope, task: draft.task, previewId: draft.preview?.previewId ?? null, ownerEpoch: id.ownerEpoch }
        return { context, draft: clone(draft) }
      })
      await this.bindings.injectContext(request.sessionId, result.context); id.check()
      return { action: 'bindContext', ...result }
    }
    if (request.action === 'inspectPlan') {
      if (!this.bindings.inspectPlan) fail('PLAN_INSPECTION_UNAVAILABLE')
      const state = await this.store.read(id.ownerKey, id.check), draft = this.draft(state, request.ref, caller)
      if (draft.target.kind !== 'generation') fail('INVALID_REQUEST')
      const sessionId = caller?.sessionId ?? request.sessionId ?? draft.task?.sessionId
      if (sessionId) this.owned(id, sessionId)
      const inspection = await this.bindings.inspectPlan(
        draft.style as GenerationPlan,
        { captured: id.captured, draftId: draft.draftId, ...(sessionId ? { sessionId } : {}), signal },
      ); id.check()
      const current = await this.store.read(id.ownerKey, id.check); this.draft(current, request.ref, caller)
      return { action: 'inspectPlan', draft: clone(draft), ...inspection }
    }
    if (request.action === 'preview') return this.preview(request, id, caller, signal)
    if (request.action === 'render') return this.render(request, id, caller, signal)
    if (request.action === 'artifact') return this.artifact(request, id, caller)
    return this.store.update(id.ownerKey, id.check, async (state) => {
      const defaults = memberDefaults(state)
      if (caller?.tool && ['patchDraft','resetDraft','copyStyle','saveDefault','applyTask'].includes(request.action)
        && 'ref' in request && this.draft(state, request.ref, caller).target.kind === 'cover') fail('COVER_SETTINGS_UI_REQUIRED')
      switch (request.action) {
        case 'openDraft': {
          validateTarget(request.target)
          const defaultsOnly = request.scope === 'defaults' && request.target.kind !== 'generation'
          if (defaultsOnly && request.task !== undefined) fail('INVALID_REQUEST')
          const sessionId = caller?.sessionId ?? request.contextSessionId
          const session = sessionId ? this.owned(id, sessionId) : undefined
          const task = defaultsOnly ? null : request.task ?? (session ? this.currentTask(state, id, session) : null)
          const taskState = task ? await this.task(state, id, task, caller) : undefined
          const base = taskState ? await this.taskStyles(taskState, id, caller, undefined, [request.target], request.target.kind === 'generation' ? undefined : defaults) : undefined
          const scope = request.scope ?? (task ? 'task' : 'preview')
          if (!['task', 'preview', 'defaults'].includes(scope) || scope === 'task' && !task) fail('TASK_NOT_OWNED')
          const draft: Draft = {
            draftId: randomUUID(),
            version: 1,
            baseRevision: defaultRevision(defaults, request.target),
            target: clone(request.target),
            scope,
            task,
            style: clone(getStyle(base?.styles ?? defaults.styles, request.target)),
            preview: null,
            dirty: false,
            updatedAt: Date.now(),
          }
          if (task) {
            const override = state.tasks[taskKey(task)]?.overrides[targetKey(request.target)]
            if (override) draft.style = clone(override)
          }
          state.drafts[draft.draftId] = draft
          if (sessionId) {
            this.grant(state, sessionId, draft.draftId)
            if (!defaultsOnly) state.draftBindings[sessionId] = draft.draftId
          }
          return { action: 'openDraft', draft: clone(draft) }
        }
        case 'patchDraft': case 'resetDraft': {
          const draft = this.draft(state, request.ref, caller), before = clone(draft.style)
          let nextStyle
          try { nextStyle = request.action === 'resetDraft' ? clone(getStyle(createDefaultStyles(), draft.target)) : patchStyle(draft.target, draft.style, request.patch) }
          catch (error) {
            if (request.action !== 'patchDraft' || !(error instanceof Error) || !('code' in error) || error.code !== 'INVALID_STYLE') throw error
            const detail = error as Error & { field?: string; expected?: string }
            const field = detail.field && detail.field.length <= 160 && /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*|\[\d{1,3}\])*$/u.test(detail.field) ? detail.field.replace(/^(subtitle|cover|editing|generation|style|patch)\./u, '') : ''
            throw new RequestValidationError(validationField('patchDraft', 'request.patch' + (field ? '.' + field : '')), detail.expected ?? '符合所选草稿类型的字段及范围')
          }
          if (draft.target.kind === 'editing') assertOriginalColor(setStyle(defaults.styles, draft.target, nextStyle), [draft.target])
          draft.style = nextStyle
          const styles = setStyle(defaults.styles, draft.target, draft.style)
          if (this.fontSelection(before) !== this.fontSelection(draft.style))
            await this.verifyDraftFonts(styles, draft.target, signal)
          id.check(); signal.throwIfAborted()
          // An explicit global cover reset starts from the defaults revision held by this lock.
          if (request.action === 'resetDraft' && draft.target.kind === 'cover' && draft.task === null && draft.scope !== 'task')
            draft.baseRevision = defaultRevision(defaults, draft.target)
          draft.version++; draft.dirty = true; draft.updatedAt = Date.now(); delete draft.previewRequestId
          return { action: request.action, draft: clone(draft), changes: styleChanges(before, draft.style) }
        }
        case 'copyStyle': {
          const from = this.draft(state, request.ref, caller)
          if (!Array.isArray(request.targets) || request.targets.length < 1 || request.targets.length > 10) fail('INVALID_STYLE')
          const drafts = request.targets.map((target) => {
            validateTarget(target); if (target.kind !== from.target.kind) fail('INVALID_STYLE')
            const style = copyStyle(from.target, from.style, target, getStyle(defaults.styles, target))
            const draft: Draft = {
              ...clone(from),
              draftId: randomUUID(),
              version: 1,
              baseRevision: defaultRevision(defaults, target),
              target: clone(target),
              style,
              preview: null,
              dirty: true,
              updatedAt: Date.now(),
            }
            delete draft.previewRequestId; state.drafts[draft.draftId] = draft
            for (const [sessionId, ids] of Object.entries(state.draftGrants ?? {})) {
              if (ids.includes(from.draftId)) this.grant(state, sessionId, draft.draftId)
            }
            return clone(draft)
          })
          return { action: 'copyStyle', drafts }
        }
        case 'saveDefault': case 'applyTask': {
          const draft = this.draft(state, request.ref, caller)
          if (request.action === 'applyTask' && draft.scope === 'defaults' && draft.task === null
            && draft.target.kind !== 'generation') fail('INVALID_REQUEST')
          if (draft.target.kind === 'editing') assertOriginalColor(setStyle(defaults.styles, draft.target, draft.style), [draft.target])
          if (request.previewId !== undefined) await this.checkPreview(draft, request.previewId, id, caller)
          const styles = setStyle(defaults.styles, draft.target, draft.style)
          if (this.fontSelection(getStyle(defaults.styles, draft.target)) !== this.fontSelection(draft.style))
            await this.verifyDraftFonts(styles, draft.target, signal)
          id.check(); signal.throwIfAborted()
          if (request.action === 'saveDefault') {
            // Older cover drafts used the revision of all defaults.
            let unchanged = request.expectedRevision === defaultRevision(defaults, draft.target)
              || (draft.target.kind === 'cover' && request.expectedRevision === defaults.revision)
            // Existing drafts predate the read-only ratio projection. Accept their original
            // full-style hash only while the stored legacy defaults remain unchanged.
            if (!unchanged && state.styles.subtitleRatios === undefined && !(draft.target.kind === 'subtitle' && draft.target.ratio)) {
              const legacy = clone(defaults.styles); delete legacy.subtitleRatios
              unchanged = request.expectedRevision === styleSha256(legacy)
            }
            if (request.expectedRevision !== draft.baseRevision || !unchanged) throw new Rejected('DEFAULTS_CONFLICT', clone(draft), clone(defaults.styles))
            if (draft.target.kind === 'editing' && (draft.style as EditingPreferences).audio.music.mode === 'selected') fail('INVALID_STYLE')
            const before = clone(getStyle(defaults.styles, draft.target))
            state.styles = setStyle(state.styles, draft.target, draft.style); state.defaultsRevision = styleSha256(state.styles)
            if (state.unselectedFontTargets) state.unselectedFontTargets = state.unselectedFontTargets.filter(
              key => key !== targetKey(draft.target),
            )
            const saved = memberDefaults(state)
            draft.baseRevision = defaultRevision(saved, draft.target); draft.scope = 'defaults'; draft.dirty = false
            return { action: 'saveDefault', styles: saved.styles, draft: clone(draft), changes: styleChanges(before, draft.style) }
          }
          const task = await this.task(state, id, request.task, caller)
          await this.taskStyles(task, id, caller, undefined, [draft.target], draft.target.kind === 'generation' ? undefined : defaults)
          if (draft.target.kind === 'editing') await this.editing(state, styles, [draft.target], id, caller, request.task.sessionId)
          task.overrides[targetKey(draft.target)] = clone(draft.style); draft.scope = 'task'; draft.task = clone(request.task); draft.dirty = false
          return { action: 'applyTask', draft: clone(draft) }
        }
        default: throw new Rejected('INVALID_REQUEST')
      }
    })
  }
  private async readTranscriptWords(
    refs: SourceFile[] | undefined,
    wav: SourceFile | undefined,
    read: (path:string)=>Promise<Buffer>,
    sourceAccess:()=>Promise<void>,
  ) {
    if (!refs || !wav) fail('TRANSCRIPT_NOT_AVAILABLE')
    const words: WorkWord[] = [], documents: Record<string, unknown>[] = []
    let previousSample = 0, sourceSamples: number | undefined
    for (const ref of refs) {
      await sourceAccess()
      const bytes = await read(ref.path); await sourceAccess()
      if (sha(bytes) !== ref.sha256) fail('SOURCE_CHANGED')
      let transcript: unknown
      try { transcript = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { fail('TRANSCRIPT_INVALID') }
      if (!object(transcript) || transcript.schema_version !== 'baishang-local-wav-transcript.v1' || transcript.status !== 'TRANSCRIBED_NOT_QC'
          || !object(transcript.source) || transcript.source.sha256 !== wav.sha256
          || !Number.isSafeInteger(transcript.source.samples) || (transcript.source.samples as number) <= 0 || !Array.isArray(transcript.words)) fail('TRANSCRIPT_INVALID')
      if (sourceSamples !== undefined && sourceSamples !== transcript.source.samples) fail('TRANSCRIPT_INVALID')
      sourceSamples = transcript.source.samples as number
      const timeline = Object.hasOwn(transcript, 'timeline') ? transcript.timeline : { coordinate_system: 'SOURCE_WAV_ABSOLUTE_SECONDS', start_sample: 0, end_sample: transcript.source.samples, sample_rate: 16000 }
      if (!object(timeline) || timeline.coordinate_system !== 'SOURCE_WAV_ABSOLUTE_SECONDS' || timeline.sample_rate !== 16000
          || !Number.isSafeInteger(timeline.start_sample) || !Number.isSafeInteger(timeline.end_sample)) fail('TRANSCRIPT_INVALID')
      const first = timeline.start_sample as number, last = timeline.end_sample as number
      if (first < previousSample || first >= last || last > (transcript.source.samples as number)) fail('TRANSCRIPT_INVALID')
      previousSample = last
      documents.push(transcript)
      if (transcript.segments !== undefined) {
        if (!Array.isArray(transcript.segments)) fail('TRANSCRIPT_INVALID')
        const flat: unknown[] = []
        for (const segment of transcript.segments) {
          if (!object(segment) || !Array.isArray(segment.words)) fail('TRANSCRIPT_INVALID')
          const segmentWords: unknown[] = segment.words
          flat.push(...segmentWords)
        }
        if (canonicalJson(flat) !== canonicalJson(transcript.words)) fail('TRANSCRIPT_INVALID')
      }
      if (words.length + transcript.words.length > 20_000) fail('TRANSCRIPT_TOO_LARGE')
      let previousEnd = first / 16000
      for (const word of transcript.words) {
        if (!object(word) || typeof word.word !== 'string' || !word.word.trim() || Array.from(word.word).length > 4096 || /[\u0000-\u001f]/u.test(word.word)
            || typeof word.start !== 'number' || !Number.isFinite(word.start) || typeof word.end !== 'number' || !Number.isFinite(word.end)
            || word.start < previousEnd - 1e-8 || word.end <= word.start || word.end > last / 16000 + 1e-8) fail('TRANSCRIPT_INVALID')
        words.push({ wordIndex: words.length, text: word.word, startSeconds: word.start, endSeconds: word.end })
        previousEnd = word.end
      }
    }
    if (!words.length) fail('TRANSCRIPT_NOT_AVAILABLE')
    return { words, documents }
  }
  private clip(value: Clip | undefined): Clip | undefined {
    if (value === undefined) return undefined
    exact(value, ['startSeconds', 'endSeconds'])
    if (!Number.isFinite(value.startSeconds) || !Number.isFinite(value.endSeconds) || value.startSeconds < 0 || value.endSeconds <= value.startSeconds) fail('INVALID_SOURCE')
    return clone(value)
  }
  private async authorizedSource(
    state: VideoSettingsState,
    sourceId: string,
    id: Identity,
    caller?: Caller,
    sessionId?: string,
    verifyBytes = true,
  ): Promise<StoredSource> {
    const source = state.sources[sourceId]; if (!source) fail('SOURCE_NOT_AUTHORIZED')
    id.retainDependency?.(canonicalJson(['source', sourceId]))
    if (source.scope !== 'member-default-audio') {
      this.owned(id, source.sessionId)
      if (caller && caller.sessionId !== source.sessionId || sessionId !== undefined && sessionId !== source.sessionId) fail('TASK_NOT_OWNED')
      if (source.receiptId) {
        id.retainUpload?.(source)
        const current = await this.bindings.resolveUpload(source.sessionId, source.receiptId, verifyBytes); id.check()
        this.owned(id, source.sessionId)
        if (current.path !== source.path || current.sha256 !== source.sha256 || current.kind !== source.kind) fail('SOURCE_CHANGED')
      }
    } else if (source.kind !== 'audio') fail('SOURCE_NOT_AUTHORIZED')
    if (source.scope === 'session' && !source.receiptId) this.bindings.assertContentReadPath(source.path)
    if (verifyBytes) await pinnedFile(source, true); id.check()
    return source
  }
  private editingPreferences(editing: RendererEditing | null | undefined): RendererEditing | null | undefined {
    if (!editing?.selection || !Object.hasOwn(editing.selection, 'frameRanges')) return editing
    const { frameRanges: _frameEvidence, ...selection } = editing.selection
    return { ...editing, selection }
  }
  private async editing(state: VideoSettingsState, styles: Styles, targets: Target[], id: Identity, caller?: Caller, sessionId?: string, sourceKind?: 'image' | 'video', verifyBytes = true): Promise<RendererEditing | undefined> {
    if (sourceKind === 'image') {
      if (targets.some(target => target.kind === 'editing')) fail('EDIT_VIDEO_REQUIRED')
      return undefined
    }
    if (!styles.editing && !targets.some(target => target.kind === 'editing')) return undefined
    const preferences = getStyle(styles, { kind: 'editing' }) as EditingPreferences
    const { music, ...audio } = preferences.audio
    if (music.mode === 'none') return { ...preferences, audio: { ...audio, music: { mode: 'none' } } }
    const file = await this.authorizedSource(state, music.sourceId, id, caller, sessionId, verifyBytes)
    if (file.kind !== 'audio') fail('INVALID_SOURCE')
    return { ...preferences, audio: { ...audio, music: { mode: 'selected', volume: music.volume, resource: { path: file.path, sha256: file.sha256 } } } }
  }
  /** Every result/read uses the current grant document, not the grant captured at start. */
  private async inputAccess(
    input: RendererInput | NonNullable<ReturnType<typeof readCoverSourceAccess>>, id: Identity, caller?: Caller,
    checkEditing = true, verifyBytes = true, authorityCaps?: RendererCapabilities,
  ): Promise<RendererCapabilities | undefined> {
    const source = input.snapshot.composition?.source ?? input.snapshot.ingest?.originalSource ?? input.source
    if (input.snapshot.ingest && canonicalJson({ kind:input.source.kind,path:input.source.path,sha256:input.source.sha256 }) !== canonicalJson(input.snapshot.ingest.workingSource)) fail('SOURCE_CHANGED')
    const state = await this.store.readAuthority(id.ownerKey, id.check)
    if (caller) {
      this.owned(id, caller.sessionId, false)
      for (const ref of input.snapshot.draftRefs) {
        if (!state.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail('DRAFT_NOT_OWNED')
        id.retainDependency?.(canonicalJson(['draft', ref.draftId]))
        id.retainDependency?.(canonicalJson(['draftGrant', caller.sessionId, ref.draftId]))
      }
    }
    const sessionId = input.snapshot.sessionId || caller?.sessionId
    if (sessionId) this.owned(id, sessionId, false)
    const binding = input.snapshot.sourceBinding
    const caps = !binding || 'sampleId' in binding ? !verifyBytes && authorityCaps ? authorityCaps : await this.bindings.capabilities() : undefined; id.check()
    const sample = caps?.samples.some(
      item => item.source.path === source.path && item.source.sha256 === source.sha256 && item.source.kind === source.kind,
    ) ?? false
    const namedSource = binding && 'sourceId' in binding ? state.sources[binding.sourceId] : undefined
    const sourceEntry = binding && 'sourceId' in binding && namedSource
      ? [binding.sourceId, namedSource] as const
      : !binding ? Object.entries(state.sources).find(
        ([, item]) => item.path === source.path && item.sha256 === source.sha256 && item.kind === source.kind,
      ) : undefined
    if (binding && 'sourceId' in binding) {
      const authorized = await this.authorizedSource(state, binding.sourceId, id, caller, sessionId, verifyBytes)
      if (authorized.path !== source.path || authorized.sha256 !== source.sha256 || authorized.kind !== source.kind) fail('SOURCE_CHANGED')
    } else if (binding && 'sampleId' in binding) {
      if (!caps?.samples.some(item => item.sampleId === binding.sampleId && item.source.path === source.path && item.source.sha256 === source.sha256 && item.source.kind === source.kind)) fail('SOURCE_CHANGED')
    } else if (binding && 'sessionId' in binding) {
      if (binding.sessionId !== sessionId || caller && caller.sessionId !== binding.sessionId) fail('SOURCE_NOT_AUTHORIZED')
      this.owned(id, binding.sessionId, false)
    } else if (!sample) {
      if (sourceEntry) await this.authorizedSource(state, sourceEntry[0], id, caller, sessionId, verifyBytes)
      else if (!sessionId) fail('SOURCE_NOT_AUTHORIZED')
      else this.owned(id, sessionId, false)
    }
    if (input.snapshot.composition) {
      const composition = input.snapshot.composition
      if (canonicalJson(composition.output) !== canonicalJson(input.snapshot.ingest?.originalSource)) fail('SOURCE_CHANGED')
      for (const item of composition.input.clips) {
        this.bindings.assertContentReadPath(item.source.path)
        if (verifyBytes) await pinnedFile(item.source, true)
        id.check()
      }
    }
    if (verifyBytes) { await pinnedFile(source, true); if (input.snapshot.ingest) await pinnedFile(input.source, true) }; id.check()
    if (input.lockedDialogue) {
      this.bindings.assertContentReadPath(input.lockedDialogue.path)
      if (verifyBytes) await pinnedFile(input.lockedDialogue, true)
      id.check()
    }
    if (checkEditing) {
      if (!('mode' in input)) fail('SOURCE_CHANGED')
      const editing = await this.editing(
        state,
        frozenStyles(input.snapshot.styles, input.snapshot.targets),
        input.snapshot.targets,
        id,
        caller,
        sessionId,
        source.kind,
        verifyBytes,
      )
      if (canonicalJson(editing ?? null) !== canonicalJson(this.editingPreferences(input.editing) ?? null)) fail('SOURCE_CHANGED')
    }
    const current = await this.store.readAuthority(id.ownerKey, id.check)
    if (sourceEntry && canonicalJson(current.sources[sourceEntry[0]] ?? null) !== canonicalJson(sourceEntry[1])) fail('SOURCE_NOT_AUTHORIZED')
    const music = 'mode' in input ? input.snapshot.styles.editing?.audio.music : undefined
    if (checkEditing && music?.mode === 'selected' && canonicalJson(current.sources[music.sourceId] ?? null) !== canonicalJson(state.sources[music.sourceId] ?? null)) fail('SOURCE_NOT_AUTHORIZED')
    if (caller) for (const ref of input.snapshot.draftRefs) if (!current.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail('DRAFT_NOT_OWNED')
    id.check()
    if (sessionId) this.owned(id, sessionId, false)
    if (caller && caller.sessionId !== sessionId) this.owned(id, caller.sessionId, false)
    return caps
  }
  private comparison(result: RendererResult, input: RendererInput): NonNullable<Preview['comparison']> {
    const find = (role: string) => {
      const artifact = result.artifacts.find(item => item.kind === 'preview' && item.role === role)
      return artifact && extname(artifact.path) === '.mp4' ? { artifactPath: artifact.path, sha256: artifact.sha256, sourceSha256: input.source.sha256, ...(artifact.parentSha256 ? { parentSha256: artifact.parentSha256 } : {}),
        ...(artifact.startSeconds !== undefined && artifact.endSeconds !== undefined ? {
          clip: { startSeconds: artifact.startSeconds, endSeconds: artifact.endSeconds },
        } : {}) } : null
    }
    const before = find('before-editing-video'), after = find('after-editing-video')
    return { before, after, ...(!before || !after ? { unavailableReason: 'COMPARISON_ARTIFACT_UNAVAILABLE' } : {}) }
  }
  private frame(value: number | undefined): void { if (value !== undefined && (!Number.isFinite(value) || value < 0)) fail('INVALID_SOURCE') }
  private async source(state: VideoSettingsState, source: Source | undefined, id: Identity, caps: RendererCapabilities, caller?: Caller, expectedSessionId?: string, beforeVerify?: (source: RendererInput['source']) => void): Promise<RendererInput['source']> {
    const selected = source ?? { sampleId: caps.samples[0]?.sampleId ?? '' }
    this.frame(selected.frameSeconds)
    let file: RendererInput['source']
    if ('sampleId' in selected) {
      exact(selected, ['sampleId', 'frameSeconds'])
      const sample = caps.samples.find(item => item.sampleId === selected.sampleId); if (!sample) fail(caps.sampleAvailability?.code ?? 'INVALID_SOURCE')
      file = clone(sample.source)
    } else if ('sourceId' in selected) {
      exact(selected, ['sourceId', 'frameSeconds'])
      const stored = await this.authorizedSource(state, selected.sourceId, id, caller, expectedSessionId, !beforeVerify)
      if (stored.kind === 'audio') fail('INVALID_SOURCE')
      file = { path: stored.path, sha256: stored.sha256, kind: stored.kind }
    } else {
      exact(selected, ['path', 'sha256', 'frameSeconds'])
      if (!caller || expectedSessionId !== undefined && expectedSessionId !== caller.sessionId) fail('SOURCE_NOT_AUTHORIZED')
      this.owned(id, caller.sessionId)
      this.bindings.assertContentReadPath(selected.path)
      const path = await realpath(selected.path); id.check()
      this.bindings.assertContentReadPath(path)
      file = { path, sha256: selected.sha256, kind: mediaKind(path) }
    }
    if (selected.frameSeconds !== undefined) file.frameSeconds = selected.frameSeconds
    // Use the ordinary authorized source kind before expensive byte verification.
    // The full upload/source checks below still run for every accepted selection.
    beforeVerify?.(file)
    if (beforeVerify && 'sourceId' in selected) await this.authorizedSource(state, selected.sourceId, id, caller, expectedSessionId)
    await pinnedFile(file, true); id.check(); return file
  }
  private async pinnedContentFile(file: SourceFile): Promise<void> {
    this.bindings.assertContentReadPath(file.path)
    await pinnedFile(file)
  }
  private async content(content: Content, id: Identity, caller?: Caller, source?: Source, caps?: RendererCapabilities): Promise<RendererInput['content']> {
    exact(content, ['title', 'subtitle', 'subtitleText', 'subtitleCues', subtitleSourceV1Field, 'subtitleFile', 'transcriptRefs', 'wav', 'platformCopy'])
    let subtitleSource = content[subtitleSourceV1Field]
    if (subtitleSource !== undefined && !isSubtitleSource(subtitleSource)) fail('INVALID_CONTENT')
    const wechatTitleDraft=content.platformCopy!==undefined && validatePlatformCopy(content.platformCopy)
    if (content.subtitleFile) {
      const file = content.subtitleFile
      exact(file, ['path', 'sha256'])
      if (!caller || content.subtitleCues || content.transcriptRefs?.length || content.wav) fail('INVALID_CONTENT')
      this.owned(id, caller.sessionId)
      if (!/\.(srt|vtt)$/iu.test(file.path)) fail('SUBTITLE_FILE_FORMAT_UNSUPPORTED')
      await this.pinnedContentFile(file); id.check()
      const fd = await open(file.path, readFlags), chunks: Buffer[] = []
      let size = 0
      try {
        const info = await fd.stat(); id.check()
        if (!info.isFile()) fail('SOURCE_CHANGED')
        if (info.size > 16 * 1024 * 1024) fail('SUBTITLE_FILE_TOO_LARGE')
        const chunksFromFile: AsyncIterable<Buffer> = fd.createReadStream({ autoClose: false })
        for await (const chunk of chunksFromFile) {
          id.check(); size += chunk.length
          if (size > info.size || size > 16 * 1024 * 1024) fail('SOURCE_CHANGED')
          chunks.push(chunk)
        }
      } finally { await fd.close() }
      const bytes = Buffer.concat(chunks); id.check()
      if (sha(bytes) !== file.sha256) fail('SOURCE_CHANGED')
      await this.pinnedContentFile(file); id.check()
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
      const timestamp = (raw: string): number => {
        const match = raw.match(/^(?:(\d+):)?(\d{2}):(\d{2})[.,](\d{3})$/u)
        if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) fail('SUBTITLE_FILE_INVALID_TIMING')
        return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000
      }
      const cues: NonNullable<Content['subtitleCues']> = []
      for (const block of text.trim().split(/\n[\t ]*\n/gu)) {
        const lines = block.split('\n')
        const [header = ''] = lines
        if (/^WEBVTT(?:\s|$)|^NOTE(?:\s|$)/u.test(header)) continue
        if (/^(STYLE|REGION)(?:\s|$)/u.test(header)) continue // Rendering uses the user's selected subtitle style.
        if (!header.includes('-->')) lines.shift() // SRT index or VTT cue identifier.
        const [, start, end] = lines.shift()?.match(/^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/u) ?? []
        if (start === undefined || end === undefined || !lines.length) fail('SUBTITLE_FILE_INVALID_TIMING')
        const cueText = lines.join('\n').replace(/<\/?(?:b|i|u|font|c|v|lang)(?:[ .][^<>]*)?>/giu, '')
          .replace(/&(amp|lt|gt|nbsp);/gu, (_, name: 'amp' | 'lt' | 'gt' | 'nbsp') => ({ amp: '&', lt: '<', gt: '>', nbsp: ' ' })[name])
        cues.push({ text: cueText, start: timestamp(start), end: timestamp(end) })
      }
      content = { ...content, subtitleCues: cues }
      subtitleSource = 'SUBTITLE_FILE'
      delete content.subtitleFile
    }
    for (const key of ['title', 'subtitle', 'subtitleText'] as const) if (content[key] !== undefined) validateContentText(content[key],'request.content.'+key)
    if (content.subtitleCues !== undefined) {
      if (!Array.isArray(content.subtitleCues) || !content.subtitleCues.length || content.transcriptRefs?.length || content.wav) fail('INVALID_CONTENT')
      let previous = 0
      for (const cue of content.subtitleCues) {
        exact(cue, ['text', 'start', 'end', 'layers'])
        if (cue.layers !== undefined) {
          if(!Array.isArray(cue.layers)||!cue.layers.length||cue.layers.length>8)fail('INVALID_CONTENT')
          const ids=new Set<string>()
          for(const layer of cue.layers){
            exact(layer,['trackId','text','layout']);exact(layer.layout,['x','y','fontSizePx','color','maxLines','maxCharsPerLine','lineSpacingPx','align'])
            if(!/^[a-zA-Z0-9_-]{1,64}$/u.test(layer.trackId)||ids.has(layer.trackId)||typeof layer.text!=='string'||!layer.text.trim())fail('INVALID_CONTENT')
            ids.add(layer.trackId)
            for(const [key,min,max,integer] of [['x',0,1,false],['y',0,1,false],['fontSizePx',1,4096,false],['maxLines',1,8,true],['maxCharsPerLine',1,120,true],['lineSpacingPx',0,1024,false]] as const){
              const value=layer.layout[key];if(value!==undefined&&(!Number.isFinite(value)||value<min||value>max||integer&&!Number.isSafeInteger(value)))fail('INVALID_CONTENT')
            }
            if(layer.layout.color!==undefined&&!/^#[0-9A-Fa-f]{6}$/u.test(layer.layout.color)||layer.layout.align!==undefined&&!['left','center','right'].includes(layer.layout.align))fail('INVALID_CONTENT')
          }
          if(cue.text!==cue.layers.map(layer=>layer.text).join('\n'))fail('INVALID_CONTENT')
        }
        if (typeof cue.text !== 'string' || !cue.text.trim() || cue.text.length > 4096 || /[\u0000-\u0008\u000b-\u001f\u007f]/u.test(cue.text) ||
          !Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < previous || cue.end <= cue.start) fail('INVALID_CONTENT')
        previous = cue.end
      }
    }
    const result: RendererInput['content'] = { ...content }
    if (content.subtitleCues !== undefined) result[subtitleSourceV1Field] = subtitleSource ?? 'USER_EDITED'
    if (wechatTitleDraft) result.wechatTitleDraft = true
    if (source && 'sampleId' in source) { result.title ??= 'AI新媒体员工工作台'; result.subtitleText ??= 'AI新媒体员工工作台' }
    delete (result as Record<string, unknown>).transcriptRefs
    for (const file of [...(content.transcriptRefs ?? []), ...(content.wav ? [content.wav] : [])]) {
      exact(file, ['path', 'sha256'])
      if (!caller) fail('SOURCE_NOT_AUTHORIZED')
      this.owned(id, caller.sessionId)
      await this.pinnedContentFile(file); id.check()
    }
    if (content.transcriptRefs) result.transcripts = clone(content.transcriptRefs)
    if (source && 'sampleId' in source && content.transcriptRefs === undefined && content.wav === undefined) {
      const sample = caps?.samples.find(item => item.sampleId === source.sampleId)
      if (sample?.transcripts) result.transcripts = clone(sample.transcripts)
      if (sample?.wav) result.wav = clone(sample.wav)
      for (const file of [
        ...(result.transcripts ?? []),
        ...(result.wav ? [result.wav] : []),
      ]) { await this.pinnedContentFile(file); id.check() }
    }
    return result
  }
  /** Read the original producer from this operation's owned preparation. */
  /** The sealed producer of this version's ingest: the redo ancestor whose own sealed request carries that exact ingest. */
  private async archivedIngestProducer(
    bound: BoundVideoExecution, input: RendererInput, task: TaskRef, id: Identity, control: WorkControl,
  ): Promise<Pick<AsrSelection, 'rendererIdentity' | 'runtime'>> {
    const own = { rendererIdentity: input.snapshot.rendererIdentity, runtime: input.runtime }
    const redoOf = (receipt: unknown): number | null => {
      const value = (receipt as { redo_of_version?: unknown } | undefined)?.redo_of_version
      return typeof value === 'number' ? value : null
    }
    let declared = redoOf(bound.receipt)
    let version = bound.reservation.version
    let found: { snapshot: Record<string, unknown>; runtime: unknown } | undefined
    for (let step = 0; step < 32 && declared !== null && declared > 0 && declared < version; step += 1) {
      if (!control.readBase) break
      const prior = await control.readBase(declared)
      if (prior.reservation.workId !== bound.reservation.workId || prior.reservation.version !== declared
        || canonicalJson(prior.task) !== canonicalJson(task)) fail('EXECUTION_BINDING_UNAVAILABLE')
      const priorReceipt = prior.receipt
      if (!priorReceipt || typeof priorReceipt.facts?.requestFileSha256 !== 'string') break
      const original = await this.sealedRenderRequest({
        path: join(priorReceipt.output_root, 'render-request.json'), sha256: priorReceipt.facts.requestFileSha256 }, id)
      if (original.requestSha256 !== priorReceipt.request_sha256) fail('RENDER_REQUEST_CHANGED')
      // A different sealed ingest ends this lineage: never borrow an earlier producer across it.
      if (canonicalJson(original.ingest ?? null) !== canonicalJson(input.snapshot.ingest)) break
      found = { snapshot: original.snapshot, runtime: original.runtime }
      version = declared
      declared = redoOf(priorReceipt)
    }
    if (!found) return own
    const producer = sealedProducer(found.snapshot, found.runtime)
    return { rendererIdentity: clone(producer.rendererIdentity), runtime: clone(producer.runtime) }
  }
  private async ingestVerificationContext(
    ingest: MediaIngest,
    task: TaskRef,
    operationId: string | undefined,
    id: Identity,
    caller: Caller | undefined,
    signal: AbortSignal,
    verifiedProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>,
  ) {
    const read = async (): Promise<Pick<AsrSelection, 'rendererIdentity' | 'runtime'> | undefined> => {
      id.check(); signal.throwIfAborted()
      if (!operationId || !this.bindings.asrPreparation) return verifiedProducer
      const record = await this.asrRecord({ action: 'read', task, operationId }, id, caller, signal)
      if (!record) return verifiedProducer
      const session = this.owned(id, task.sessionId)
      if (record.ownerKey !== id.ownerKey || canonicalJson(record.task) !== canonicalJson(task) || record.operationId !== operationId
        || record.cwd !== session.cwd || record.selection.cwd !== session.cwd
        || canonicalJson(record.selection.request.task) !== canonicalJson(task) || record.selection.request.operationId !== operationId
        || canonicalJson(record.selection.selected.ingest ?? null) !== canonicalJson(ingest)
        || !this.bindings.canReadSealedSelection?.(record.selection)
          && canonicalJson(Object.entries(record.selection.runtime)
            .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())
          !== canonicalJson(Object.entries(this.bindings.runtime)
            .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())) fail('INGEST_PRODUCER_BINDING_CHANGED')
      await this.checkAsrSelection(record.selection, id, caller, signal, false, false, false, true)
      const producer = clone({ rendererIdentity: record.selection.rendererIdentity, runtime: record.selection.runtime })
      if (verifiedProducer && canonicalJson(producer) !== canonicalJson(verifiedProducer)) fail('INGEST_PRODUCER_BINDING_CHANGED')
      return producer
    }
    const historicalProducer = await read()
    return { ...(historicalProducer ? { historicalProducer } : {}), assertCurrent: async (): Promise<void> => {
      if (canonicalJson(await read() ?? null) !== canonicalJson(historicalProducer ?? null)) fail('INGEST_PRODUCER_BINDING_CHANGED')
    } }
  }
  private async verifyInput(
    input: RendererInput,
    id: Identity,
    caller?: Caller,
    access?: (verifyBytes?: boolean) => Promise<void>,
    signal = new AbortController().signal,
    producerOperationId?: string, historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>,
  ): Promise<void> {
    const authorityCaps = access ? (await access(), undefined) : await this.inputAccess(input, id, caller)
    // SR-02: per-MiB tick for these passes; the full access check above still runs at every pass start and end.
    const tick = () => new Promise<void>((resolve) => { signal.throwIfAborted(); resolve() })
    if (input.snapshot.ingest) {
      const producer = await this.ingestVerificationContext(
        input.snapshot.ingest,
        { sessionId: input.snapshot.sessionId, taskId: input.snapshot.taskId },
        producerOperationId ?? input.snapshot.operationId,
        id,
        caller,
        signal,
        historicalProducer,
      )
      await this.bindings.verifyIngest(input.snapshot.ingest, { signal, ...producer, ...(id.confirmedWriter ? {
        confirmedImplementation:id.confirmedWriter.implementation,
      } : {}), assertCurrent: async () => {
        await producer.assertCurrent(); id.check(); signal.throwIfAborted()
        if (access) await access(false); else await this.inputAccess(input, id, caller, false, false, authorityCaps)
        await producer.assertCurrent()
      }, assertTick: tick })
      await producer.assertCurrent()
    }
    if (input.snapshot.composition) await this.bindings.verifyComposition(
      input.snapshot.composition,
      { signal, assertCurrent:async()=>{
        id.check();signal.throwIfAborted()
        if(access)await access(false)
        else await this.inputAccess(input,id,caller,false,false,authorityCaps)
      },assertTick:tick },
    )
    const music = input.editing?.audio.music.mode === 'selected' ? input.editing.audio.music.resource : undefined
    for (const file of [
      input.source,
      ...input.snapshot.fonts,
      input.runtime.ffmpeg,
      input.runtime.ffprobe,
      ...(music ? [music] : []),
    ]) { await pinnedFile(file, file === input.source || file === music); id.check() }
    for (const file of [
      ...(input.content.transcripts ?? []),
      ...(input.content.wav ? [input.content.wav] : []),
    ]) { await this.pinnedContentFile(file); id.check() }
    if (input.pauseAsr) for (const file of [
      ...input.pauseAsr.transcripts,
      input.pauseAsr.wav,
    ]) { await this.pinnedContentFile(file); id.check() }
    const caps = await this.bindings.capabilities(); id.check()
    if (id.confirmedWriter ? styleSha256(input.snapshot.rendererIdentity) !== id.confirmedWriter.rendererSha256
      : canonicalJson(caps.rendererIdentity) !== canonicalJson(input.snapshot.rendererIdentity)) fail('RENDERER_CHANGED')
    const reusedCovers = input.reusedCovers ?? []
    const fontTargets = input.reusedCovers ? input.snapshot.targets.filter(target => target.kind !== 'cover'
      || !reusedCovers.some(cover => cover.platform === target.platform && cover.orientation === target.orientation))
      : input.snapshot.targets
    const currentFonts = await this.fonts(input.snapshot.styles, fontTargets, caps); id.check()
    const recordedFonts = input.snapshot.fonts
    const currentFontJson = canonicalJson(currentFonts)
    if (currentFontJson !== canonicalJson(recordedFonts) && (!id.confirmedWriter || currentFontJson !== canonicalJson(
      relocatedWriterFonts(recordedFonts, input.runtime.ffmpeg.path, this.bindings.runtime.ffmpeg.path),
    ))) fail('FONT_CHANGED')
    if (access) await access(); else await this.inputAccess(input, id, caller)
  }
  private verifyParents(artifacts: Artifact[], input: RendererInput): void {
    const masters = artifacts.filter(editedArtifact)
    const videos = artifacts.filter(item => item.kind === 'video' && item.role !== 'edited-master')
    for (const artifact of artifacts.filter(item => item.kind === 'preview')) {
      const role = artifact.role ?? ''
      if (['before-editing', 'before-editing-video'].includes(role)) {
        if (artifact.parentSha256 !== input.source.sha256) fail('ARTIFACT_PARENT_MISMATCH')
      } else if (role === 'clean-cover-frame') {
        if (!artifactsHaveSingleFinal(artifacts) || !input.snapshot.targets.some(target => target.kind === 'cover')
          || artifact.parentSha256 !== input.source.sha256) fail('ARTIFACT_PARENT_MISMATCH')
      } else if (['after-editing', 'after-editing-video'].includes(role)) {
        const [master] = masters
        if (masters.length !== 1 || !master || artifact.parentSha256 !== master.sha256) fail('ARTIFACT_PARENT_MISMATCH')
      } else {
        const cover = artifacts.find(item => item.kind === 'cover' && item.sha256 === artifact.parentSha256
          && input.snapshot.targets.some(target => target.kind === 'cover' && item.platform === target.platform && item.orientation === target.orientation))
        const [video] = videos
        if (!cover && (videos.length !== 1 || !video || artifact.parentSha256 !== video.sha256)) fail('ARTIFACT_PARENT_MISMATCH')
      }
    }
  }
  private async verifyResult(
    result: Omit<RendererResult, 'status'> & { status?: unknown },
    input: RendererInput,
    requestSha256: string,
    id: Identity,
    caller?: Caller,
    access?: (verifyBytes?: boolean) => Promise<void>,
    producerOperationId?: string, historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>,
  ): Promise<Artifact[]> {
    const rendered = (value: typeof result): value is RendererResult => value.status === 'RENDERED_LOCAL'
    if (!rendered(result) || result.snapshotId !== input.snapshot.id || result.snapshotSha256 !== input.snapshot.sha256 || result.sourceSha256 !== input.source.sha256 || result.requestSha256 !== requestSha256 || !Array.isArray(result.artifacts) || !result.artifacts.length) fail('RENDER_FAILED')
    await this.verifyRequest(input, requestSha256, result.requestFileSha256, id, caller, access, producerOperationId, historicalProducer)
    if (input.mode === 'final' || result.evidence) await this.evidence(result, input, 'render-result.json', id)
    const commands = 'commands' in result ? result.commands : undefined
    const reusedCovers = input.reusedCovers ?? []
    const copyOnly = input.reusedCovers !== undefined && !input.editing && !input.clip && !input.content.subtitleCues?.length
      && input.snapshot.targets.every(target => target.kind === 'cover')
    const renderTargets = copyOnly ? [] : input.reusedCovers ? input.snapshot.targets.filter(target => target.kind !== 'cover'
      || !reusedCovers.some(cover => cover.platform === target.platform && cover.orientation === target.orientation))
      : input.snapshot.targets
    if (copyOnly && result.artifacts.some(a => a.role !== 'platform-copy' || a.kind !== 'receipt')) fail('COVER_VERSION_BINDING_INVALID')
    await this.verifyArtifacts(result.artifacts, input, renderTargets, id, commands)
    this.verifyEditedCoverResult(input.content, result, commands)
    if (input.mode === 'final' || input.subtitleDisplay !== undefined) await this.verifySubtitleFacts(result.measurements, result.artifacts, input, requestSha256, id, renderTargets, commands)
    if (input.editing && !result.editing) fail('RENDER_FAILED')
    if (result.editing) {
      const evidence = result.editing
      const singleFinal = artifactsHaveSingleFinal(result.artifacts)
      if (singleFinal) {
        if (audioTailClockPolicy(input.snapshot.rendererIdentity) === 'codec-peak-v1' && !Array.isArray(commands)) fail('INVALID_RENDER_FACTS')
        const recorded = await this.singleFinalEvidence(result.artifacts, input, requestSha256, id, commands)
        const comparable = { ...evidence, artifacts: evidence.artifacts.filter(item => !result.artifacts.some(ref => ref.role === 'editing' && ref.path === item.path)) }
        if (canonicalJson(recorded) !== canonicalJson(comparable)) fail('INVALID_RENDER_FACTS')
      }
      const subtitleFinal = singleFinal && input.snapshot.targets.some(target => target.kind === 'subtitle')
      const authoredSubtitles = subtitleFinal && !!input.content.subtitleCues?.length
      // The single-final renderer also emits editing evidence for subtitle burn-in over a bound transcript.
      const boundSubtitles = subtitleFinal && input.snapshot.targets.length === 1 && input.mode === 'final' && input.source.kind === 'video'
        && !!input.content.wav && !!input.content.transcripts?.length
      if ((!input.editing && !input.clip && !input.subtitleRevision && !authoredSubtitles && !boundSubtitles
          && !(singleFinal && syntheticSubtitlePreview(input)))
        || input.editing && canonicalJson(evidence.settings) !== canonicalJson(input.editing)
        || evidence.source.path !== input.source.path || evidence.source.sha256 !== input.source.sha256
        || canonicalJson(evidence.runtime) !== canonicalJson(input.runtime) || !Array.isArray(evidence.artifacts)) fail('RENDER_FAILED')
      for (const artifact of evidence.artifacts) {
        if (!safeText(artifact.path) || isAbsolute(artifact.path) || !within(input.outputRoot, resolve(input.outputRoot, artifact.path))
          || !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || !safeText(artifact.kind)) fail('RENDER_FAILED')
        const path = resolve(input.outputRoot, artifact.path)
        await pinnedFile({ path, sha256: artifact.sha256 }); id.check()
        if ((await lstat(path)).size !== artifact.bytes) fail('SOURCE_CHANGED')
      }
    }
    if (access) await access(); else await this.inputAccess(input, id, caller)
    return clone(result.artifacts)
  }
  private verifyEditedCoverResult(content: Pick<RendererInput['content'], 'editedCover'> | null | undefined, result: RendererResult, commands: unknown): void {
    const edited = content?.editedCover
    if (!edited) return
    const images = result.artifacts.filter(item => item.kind === 'cover')
    const projects = result.artifacts.filter(item => item.kind === 'receipt' && item.role === 'cover-project')
    const [image] = images, [project] = projects
    if (images.length !== 1 || !image || image.sha256 !== edited.image.sha256
      || projects.length !== 1 || !project || project.sha256 !== edited.project.sha256) fail('INVALID_RENDER_FACTS')
    const rows = result.measurements.targets
    if (!Array.isArray(rows)) fail('INVALID_RENDER_FACTS')
    const measurement = rows.find(item => object(item) && object(item.target) && item.target.kind === 'cover')
    verifyEditedCoverDecode(edited, measurement, commands)
  }
  private async verifyRequest(
    input: RendererInput, requestSha256: string, requestFileSha256: string,
    id: Identity, caller?: Caller, access?: (verifyBytes?: boolean) => Promise<void>, producerOperationId?: string,
    historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>,
  ): Promise<void> {
    await this.verifyInput(input, id, caller, access, undefined, producerOperationId, historicalProducer)
    await pinnedFile({ path: join(input.outputRoot, 'host-request.json'), sha256: sha(canonicalJson(input)) }); id.check()
    if (input.mode === 'final') await pinnedFile({ path: join(input.outputRoot, 'snapshot.json'), sha256: sha(canonicalJson(input.snapshot)) })
    await pinnedFile({ path: join(input.outputRoot, 'render-request.json'), sha256: requestFileSha256 }); id.check()
    const requestBytes = await readFile(join(input.outputRoot, 'render-request.json'), { flag: readFlags })
    if (requestBytes.length > 32 * 1024 * 1024) fail('RENDER_EVIDENCE_TOO_LARGE')
    const frozen = JSON.parse(requestBytes.toString('utf8')) as RendererInput & { requestSha256?: string }
    const { requestSha256: _requestSha256, ...requestBody } = frozen
    if (sha(requestBytes) !== requestFileSha256 || canonicalJson(requestBody) !== canonicalJson(input)
      || this.bindings.requestSha256(frozen) !== requestSha256) fail('RENDER_REQUEST_CHANGED')
  }
  private async evidence(
    value: unknown, input: RendererInput, name: string, id: Identity,
  ): Promise<{ path: string; sha256: string; bytes: number }> {
    if (!object(value) || !object(value.evidence)) fail('RENDER_EVIDENCE_REQUIRED')
    const { evidence, ...body } = value
    if (evidence.path !== join(input.outputRoot, name) || typeof evidence.sha256 !== 'string'
      || !Number.isSafeInteger(evidence.bytes) || !finiteRange(evidence.bytes, 1, 32 * 1024 * 1024)) fail('INVALID_RENDER_EVIDENCE')
    const pin = { path: evidence.path, sha256: evidence.sha256, bytes: evidence.bytes }
    const parsed = await this.evidenceJson(pin, id)
    if (canonicalJson(parsed) !== canonicalJson(body)) fail('RENDER_EVIDENCE_CHANGED')
    return { ...pin, path: name }
  }
  private async evidenceJson(pin: SourceFile & { bytes?: number }, id: Identity): Promise<Record<string, unknown>> {
    await pinnedFile(pin); id.check()
    const info = await lstat(pin.path)
    if (info.size > 32 * 1024 * 1024 || pin.bytes !== undefined && pin.bytes !== info.size) fail('INVALID_RENDER_EVIDENCE')
    const bytes = await readFile(pin.path, { flag: readFlags }); id.check()
    if (sha(bytes) !== pin.sha256 || bytes.length !== info.size) fail('SOURCE_CHANGED')
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    if (!object(value)) fail('INVALID_RENDER_EVIDENCE')
    return value
  }
  /** A sealed render request must at least be an object with a request digest; the producer is narrowed when adopted. */
  private async sealedRenderRequest(
    pin: SourceFile & { bytes?: number }, id: Identity,
  ): Promise<{ requestSha256: string; snapshot: Record<string, unknown>; runtime: unknown; ingest: unknown }> {
    const original = await this.evidenceJson(pin, id)
    const requestSha256 = original.requestSha256, snapshot = original.snapshot, runtime = original.runtime
    if (typeof requestSha256 !== 'string' || !object(snapshot)) fail('RENDER_REQUEST_CHANGED')
    return { requestSha256, snapshot, runtime, ingest: snapshot.ingest }
  }
  private async verifyArtifacts(
    artifacts: Artifact[],
    input: RendererInput,
    targets: Target[],
    id: Identity,
    commands?: unknown,
  ): Promise<Record<string, unknown> | undefined> {
    if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 48) fail('RENDER_FAILED')
    const seen = new Set<string>()
    for (const artifact of artifacts) {
      if (!object(artifact) || !safeText(artifact.path) || isAbsolute(artifact.path)
        || !within(input.outputRoot, resolve(input.outputRoot, artifact.path))
        || relative(input.outputRoot, resolve(input.outputRoot, artifact.path)) !== artifact.path || seen.has(artifact.path)
        || !['video', 'master', 'cover', 'preview', 'audio', 'transcript', 'receipt'].includes(artifact.kind)) fail('RENDER_FAILED')
      seen.add(artifact.path)
      if (artifact.role !== undefined && !safeText(artifact.role)) fail('RENDER_FAILED')
      if (artifact.kind === 'cover' && !targets.some(target => target.kind === 'cover' && target.platform === artifact.platform && target.orientation === artifact.orientation)) fail('RENDER_FAILED')
      if (artifact.kind === 'cover' && artifact.role !== undefined && artifact.role !== (artifact.orientation === 'vertical' ? 'portrait_3_4' : 'landscape_4_3')) fail('RENDER_FAILED')
      if (artifact.kind === 'master' && artifact.role !== 'edited-master') fail('RENDER_FAILED')
      if (artifact.role === 'edited-master' && (!['video', 'master'].includes(artifact.kind) || !input.editing && !input.clip && !input.subtitleRevision)) fail('RENDER_FAILED')
      if (artifact.kind === 'video' && artifact.role !== 'edited-master' && !editedArtifact(artifact) && !targets.some(target => target.kind === 'subtitle')) fail('RENDER_FAILED')
      if (['video', 'master', 'cover', 'preview'].includes(artifact.kind) && (!Number.isSafeInteger(artifact.width) || !Number.isSafeInteger(artifact.height)
        || !finiteRange(artifact.width, 1, 4096) || !finiteRange(artifact.height, 1, 4096))) fail('RENDER_FAILED')
      await pinnedFile({ path: resolve(input.outputRoot, artifact.path), sha256: artifact.sha256 }); id.check()
      if (artifact.bytes !== undefined && (!Number.isSafeInteger(artifact.bytes) || artifact.bytes < 0 || (await lstat(resolve(input.outputRoot, artifact.path))).size !== artifact.bytes)) fail('SOURCE_CHANGED')
    }
    const copies=input.content.platformCopy??{},declared=artifacts.filter(artifact=>artifact.role==='platform-copy')
    if(declared.length!==Object.keys(copies).length)fail('PLATFORM_COPY_ARTIFACT_INVALID')
    for(const [platform,fields] of Object.entries(copies)){
      const matches=declared.filter(artifact=>artifact.kind==='receipt'&&artifact.platform===platform&&artifact.path===`publish-copy-${platform}.json`)
      const [match] = matches
      if (matches.length !== 1 || !match) fail('PLATFORM_COPY_ARTIFACT_INVALID')
      const bytes=await readFile(resolve(input.outputRoot,match.path),{ flag:readFlags });id.check()
      if(bytes.length>100000||sha(bytes)!==match.sha256||canonicalJson(JSON.parse(bytes.toString()))!==canonicalJson(fields))fail('PLATFORM_COPY_ARTIFACT_INVALID')
    }
    for (const target of targets) {
      if (!artifacts.some(artifact => target.kind === 'cover'
        ? artifact.kind === 'cover' && artifact.platform === target.platform && artifact.orientation === target.orientation
        : target.kind === 'editing' ? editedArtifact(artifact)
          : target.kind === 'subtitle' && artifact.kind === 'video' && artifact.role !== 'edited-master')) fail('RENDER_TARGET_INCOMPLETE')
      if (target.kind !== 'subtitle' || !target.ratio) continue
      const [rw, rh] = target.ratio.split(':').map(Number)
      const videos = artifacts.filter(item => item.kind === 'video' && item.role !== 'edited-master')
      const [video] = videos
      if (videos.length !== 1 || !video || !Number.isSafeInteger(video.width) || !Number.isSafeInteger(video.height)
        || !finiteRange(video.width, 160, 4096) || !finiteRange(video.height, 120, 4096)
        || rw === undefined || rh === undefined || video.width * rh !== video.height * rw) fail('SUBTITLE_RATIO_DIMENSIONS_MISMATCH')
    }
    const singles = artifacts.filter(artifact => artifact.renderGraphVersion !== undefined)
    const [single] = singles
    if (singles.length && (singles.length !== 1 || !single || single.kind !== 'video' || single.role !== 'final-video'
      || single.renderGraphVersion !== 1 || artifacts.some(item => item.role === 'edited-master'))) fail('INVALID_RENDER_FACTS')
    const master = artifacts.find(artifact => artifact.role === 'edited-master')
    for (const artifact of artifacts.filter(item => item.kind === 'video' && item.role === 'final-video'))
      if (master && artifact.parentSha256 !== master.sha256 || !master && artifact.parentSha256 !== undefined && artifact.parentSha256 !== input.source.sha256) fail('ARTIFACT_PARENT_MISMATCH')
    this.verifyParents(artifacts, input)
    if (singles.length) return this.singleFinalEvidence(artifacts, input, this.bindings.requestSha256(input), id, commands)
  }
  private singleFinalSettings(editing: RendererInput['editing'], rendererIdentity: { receiptPolicy?: unknown } | null | undefined) {
    if (editing) return editing
    const settings = clone(getStyle(createDefaultStyles(), { kind: 'editing' }) as EditingPreferences)
    settings.pause = 'preserve'
    if (rendererIdentity?.receiptPolicy === 'codec-peak-v1')
      settings.audio.loudness = { enabled: false, integratedLufs: -16, truePeakDbtp: -1.5, lra: 11 }
    return settings
  }
  /** Verify the new producer graph through its declared, hashed receipt; legacy graphs keep their old path. */
  private async singleFinalEvidence(
    artifacts: Artifact[],
    input: RendererInput,
    digest: string,
    id: Identity,
    commands?: unknown,
  ): Promise<Record<string, unknown>> {
    const finals = artifacts.filter(
      (item): item is Artifact & { kind: 'video' } => item.kind === 'video' && item.role === 'final-video' && item.renderGraphVersion === 1,
    )
    const receipts = artifacts.filter(item => item.kind === 'receipt' && item.role === 'editing')
    const [video] = finals, [receipt] = receipts
    if (finals.length !== 1 || receipts.length !== 1 || !video || !receipt || artifacts.filter(item => ['video', 'master'].includes(item.kind)).length !== 1) fail('INVALID_RENDER_FACTS')
    const videoPath = resolve(input.outputRoot, video.path)
    if (video.parentSha256 !== input.source.sha256 || video.sha256 === input.source.sha256 || videoPath === input.source.path) fail('ARTIFACT_PARENT_MISMATCH')
    const data = await this.evidenceJson({ ...receipt, path: resolve(input.outputRoot, receipt.path) }, id)
    const single = data.singleFinal, reedit = data.reeditSource, encoding = data.encoding
    const sourceCopy = input.editing?.outputEncoding?.codec === 'source-copy'
    const expectedEditing = this.singleFinalSettings(input.editing, input.snapshot.rendererIdentity)
    if (data.schemaVersion !== 1 || canonicalJson(data.source) !== canonicalJson(input.source)
      || canonicalJson(data.runtime) !== canonicalJson(input.runtime) || !object(data.settings)
      || canonicalJson(data.settings) !== canonicalJson(expectedEditing)
      || !object(single) || !object(reedit) || !object(encoding) || !Array.isArray(data.artifacts)) fail('INVALID_RENDER_FACTS')
    exact(single, ['schemaVersion', 'source', 'video', 'graph', 'targets', 'subtitle', 'subtitleCoverage', 'requestSha256'])
    if (single.schemaVersion !== 1 || single.requestSha256 !== digest || canonicalJson(single.source) !== canonicalJson(input.source)
      || canonicalJson(single.video) !== canonicalJson(video)
      || canonicalJson(single.targets) !== canonicalJson(input.snapshot.targets.filter(target => ['editing', 'subtitle'].includes(target.kind)))
      || reedit.cleanEditedMaster !== (sourceCopy?'NOT_CREATED_SOURCE_COPY':'NOT_CREATED_SINGLE_ENCODE') || reedit.burnedFinalNotRevisionSource !== true
      || canonicalJson(reedit.original) !== canonicalJson(input.source)
      || canonicalJson(reedit.originalContent) !== canonicalJson(input.content)
      || canonicalJson(reedit.settings) !== canonicalJson(data.settings) || canonicalJson(reedit.segments) !== canonicalJson(data.segments)) fail('INVALID_RENDER_FACTS')
    const internalPin = async (value: unknown): Promise<SourceFile> => {
      if (!object(value) || !safeText(value.path) || !isAbsolute(value.path) || !within(input.outputRoot, value.path)
        || typeof value.sha256 !== 'string') fail('INVALID_RENDER_FACTS')
      const pin = { path: value.path, sha256: value.sha256 }
      await pinnedFile(pin); id.check(); return pin
    }
    const coverageArtifacts = artifacts.filter(item => item.kind === 'receipt' && item.role === 'subtitle-coverage')
    if (coverageArtifacts.length !== (single.subtitleCoverage === undefined ? 0 : 1)) fail('INVALID_RENDER_FACTS')
    if (single.subtitleCoverage !== undefined) {
      const coveragePin = await internalPin(single.subtitleCoverage), [artifact] = coverageArtifacts
      if (!artifact || resolve(input.outputRoot, artifact.path) !== coveragePin.path || artifact.sha256 !== coveragePin.sha256) fail('INVALID_RENDER_FACTS')
      const coverage = await this.evidenceJson(coveragePin, id)
      if (coverage.schema !== 'subtitle-coverage-report.v1' || coverage.phase !== 'POST_RENDER'
        || coverage.sourceSha256 !== input.source.sha256 || coverage.outputVideoSha256 !== video.sha256
        || !finiteRange(coverage.coverageRatio, 0, 1) || !['OK', 'WARN', 'INSUFFICIENT'].includes(String(coverage.verdict))) fail('INVALID_RENDER_FACTS')
    }
    const graph = await internalPin(single.graph)
    const outputAudio = editingOutputAudio(input)
    const originalVideo = verifySourceCopy(data, input)?.originalVideo
    const copyVideo = sourceCopy ? (object(originalVideo) ? originalVideo : fail('INVALID_RENDER_FACTS')) : undefined
    const outputCodec = copyVideo ? copyVideo.codec_name : expectedEditing.outputEncoding?.codec ?? 'h264'
    const outputDepth = expectedEditing.outputEncoding?.bitDepth ?? 8, previewVideoEncode = outputCodec === 'hevc'
    if (encoding.finalEncodeCount !== (sourceCopy ? 0 : 1) || encoding.outputPath !== videoPath || encoding.ingestEncodeCount !== null
      || encoding.audio !== outputAudio.label || encoding.previewVideoEncodeCount !== (previewVideoEncode ? 2 : 1)
      || encoding.previewAudioEncodeCount !== (outputAudio.pcm ? 2 : 1)
      || encoding.previewRemuxCount !== (outputAudio.pcm || previewVideoEncode ? 0 : 1)
      || !Array.isArray(encoding.attempts) || encoding.attempts.length < 1 || encoding.attempts.length > 2) fail('INVALID_RENDER_FACTS')
    const expectedEncoder = sourceCopy ? 'copy' : outputCodec === 'hevc' ? 'hevc_videotoolbox' : encoding.attempts.length === 1 ? 'h264_videotoolbox' : 'libopenh264'
    const expectedProfile = copyVideo ? copyVideo.profile : outputCodec === 'h264' ? 'High' : outputDepth === 10 ? 'Main 10' : 'Main'
    if (outputCodec === 'hevc' && encoding.attempts.length !== 1) fail('INVALID_RENDER_FACTS')
    const success: unknown = encoding.attempts.at(-1)
    if (!object(success) || success.status !== 'SUCCEEDED' || success.encoder !== encoding.encoder
      || encoding.encoder !== expectedEncoder) fail('INVALID_RENDER_FACTS')
    if (encoding.attempts.length === 2) {
      const failed: unknown = encoding.attempts[0]
      if (!object(failed) || failed.encoder !== 'h264_videotoolbox' || failed.status !== 'FAILED'
        || !Number.isSafeInteger(failed.sessionError) || failed.sessionError === 0
        || !safeText(failed.stage) || !failed.stage.endsWith('final-encode-h264_videotoolbox')) fail('INVALID_RENDER_FACTS')
    }
    for (const item of data.artifacts) {
      if (!object(item) || !artifacts.some(artifact => canonicalJson(artifact) === canonicalJson(item))) fail('INVALID_RENDER_FACTS')
    }
    const qc = data.qc, technical = object(qc) ? qc.technical : undefined
    if (!object(qc) || !object(technical) || qc.semantic !== 'UNVERIFIED' || technical.schemaVersion !== 1
      || technical.status !== 'MEASURED' || technical.videoSha256 !== video.sha256 || technical.fullDecode !== 'PASS'
      || canonicalJson(technical.runtime) !== canonicalJson(input.runtime) || !object(data.settings.audio)
      || canonicalJson(technical.targets) !== canonicalJson(data.settings.audio.loudness)
      || !object(technical.targets) || !Array.isArray(technical.warnings)
      || canonicalJson(technical.warnings) !== canonicalJson(qc.warnings)
      || !finiteRange(technical.avDurationDifferenceSeconds, 0, .0201)
      || technical.videoProfile !== expectedProfile || !sourceCopy && expectedEditing.outputEncoding && (technical.videoCodec !== outputCodec || technical.pixelFormat !== (outputDepth === 10 ? 'yuv420p10le' : 'yuv420p')) || technical.audioCodec !== outputAudio.codec || technical.audioSampleRate !== outputAudio.rate) fail('INVALID_RENDER_FACTS')
    const silent = technical.loudnessMeasurementStatus === 'DIGITAL_SILENCE'
    const unrequested = technical.targets.enabled === false && technical.loudnessMeasurementStatus === 'NOT_REQUESTED'
    if (silent || unrequested ? technical.integratedLufs !== null || technical.truePeakDbtp !== null
      : technical.loudnessMeasurementStatus !== 'FINITE' || !finiteRange(technical.integratedLufs, -Number.MAX_VALUE, Number.MAX_VALUE)
        || !finiteRange(technical.truePeakDbtp, -Number.MAX_VALUE, Number.MAX_VALUE)) fail('INVALID_RENDER_FACTS')
    const spans = (value: unknown): unknown[] => {
      if (!Array.isArray(value) || value.length > Number.MAX_SAFE_INTEGER) fail('INVALID_RENDER_FACTS')
      let last = 0
      for (const span of value) {
        if (!object(span) || !finiteRange(span.start, last, Number.MAX_SAFE_INTEGER) || !finiteRange(
          span.end,
          span.start,
          Number.MAX_SAFE_INTEGER,
        )
          || !finiteRange(span.duration, 0, Number.MAX_SAFE_INTEGER) || Math.abs(span.end - span.start - span.duration) > .001) fail('INVALID_RENDER_FACTS')
        last = span.end
      }
      return value
    }
    const black = spans(technical.blackSpans), silence = spans(technical.silences)
    if (typeof technical.firstFrameBlack !== 'boolean' || !Number.isSafeInteger(technical.decodedPcmBytes)
      || !finiteRange(technical.decodedPcmBytes, 2, 0xffff0000) || technical.decodedPcmBytes % 2
      || !Number.isSafeInteger(technical.clippedSamples) || !finiteRange(technical.clippedSamples, 0, technical.decodedPcmBytes / 2)
      || technical.openSilenceStart !== null && !finiteRange(technical.openSilenceStart, 0, Number.MAX_SAFE_INTEGER)
      || technical.clippedSampleMethod !== 'decoded PCM16 full-scale observations') fail('INVALID_RENDER_FACTS')
    const warnings = [
      ...(black.length ? ['BLACK_SPAN'] : []), ...(technical.firstFrameBlack ? ['FIRST_FRAME_BLACK'] : []),
      ...(silence.length || technical.openSilenceStart !== null ? ['SILENCE_SPAN'] : []),
      ...(technical.clippedSamples ? ['CLIPPED_PCM_SAMPLES'] : []),
      ...(technical.targets.enabled && (silent || Math.abs(
        (technical.integratedLufs as number) - (technical.targets.integratedLufs as number),
      ) > 1
        || (technical.truePeakDbtp as number) >= -1
        || ['dynamic-loudness-v1', 'codec-peak-v1'].includes(audioTailClockPolicy(input.snapshot.rendererIdentity))
          && (technical.truePeakDbtp as number) > (technical.targets.truePeakDbtp as number)) ? ['LOUDNESS_TARGET_MISSED'] : []),
    ]
    if (canonicalJson(technical.warnings) !== canonicalJson(warnings)) fail('INVALID_RENDER_FACTS')
    const qcArtifacts = artifacts.filter(item => item.kind === 'receipt' && item.role === 'content-qc')
    const [qcArtifact] = qcArtifacts
    if (qcArtifacts.length !== 1 || !qcArtifact) fail('INVALID_RENDER_FACTS')
    const qcFile = await this.evidenceJson({ ...qcArtifact, path: resolve(input.outputRoot, qcArtifact.path) }, id)
    if (qcFile.schema_version !== 'baishang-video-content-qc.v1' || qcFile.status !== 'NEEDS_REVIEW'
      || qcFile.video_sha256 !== video.sha256 || canonicalJson(qcFile.technical) !== canonicalJson(technical)
      || qcFile.technical_status !== (warnings.some(code => ['CLIPPED_PCM_SAMPLES', 'LOUDNESS_TARGET_MISSED'].includes(code)) ? 'FAIL' : 'PASS')) fail('INVALID_RENDER_FACTS')
    // The pure helper is also normally emitted for both delivery receipt readers.
    let boundAnalysisSamples: number | undefined
    const originalWords: Record<string, unknown>[] = (input.content.subtitleCues ?? []).map(
      cue => ({ word:cue.text,start:cue.start,end:cue.end,...(cue.layers?{ layers:cue.layers }:{}) }),
    )
    const originalDocuments: Record<string, unknown>[] = input.content.subtitleCues?.length ? [
      { words:originalWords,segments:originalWords.map(word=>({ words:[word] })) },
    ] : []
    const analysis = input.pauseAsr ?? input.content
    const pauseWords: Record<string, unknown>[] | undefined = input.pauseAsr ? [] : undefined
    for (const pin of analysis.transcripts ?? []) {
      const original = await this.evidenceJson(pin, id)
      if (pauseWords) {
        if (original.schema_version !== 'baishang-local-wav-transcript.v1' || original.status !== 'TRANSCRIBED_NOT_QC'
          || original.synthetic === true || original.asr_run === false || ['SYNTHETIC_PREVIEW_NOT_ASR','SYNTHETIC_TRANSCRIPT_NOT_ASR','AUTHORED_TIMED_SUBTITLES_NOT_ASR'].includes(String(original[subtitleEvidenceSourceField]))) fail('INVALID_RENDER_FACTS')
      } else originalDocuments.push(original)
      if (!object(original.source) || original.source.sha256 !== analysis.wav?.sha256
        || !Number.isSafeInteger(original.source.samples)
        || !finiteRange(original.source.samples, 1, 19200001) || !Array.isArray(original.words)
        || boundAnalysisSamples !== undefined && original.source.samples !== boundAnalysisSamples) fail('INVALID_RENDER_FACTS')
      boundAnalysisSamples = original.source.samples
      for (const word of original.words) { if (!object(word)) fail('INVALID_RENDER_FACTS'); (pauseWords ?? originalWords).push(word) }
    }
    const fps = verifyAudioTailClock(data, input, boundAnalysisSamples)
    if (audioTailClockPolicy(input.snapshot.rendererIdentity) === 'codec-peak-v1') {
      // Only the new auxiliary evidence needs this bounded same-FD read here; Host publication still owns access.
      const readInternal = async (pin: SourceFile, asText = false): Promise<string | undefined> => {
        if (!within(input.outputRoot, pin.path) || !/^[a-f0-9]{64}$/u.test(pin.sha256)) fail('INVALID_RENDER_FACTS')
        const parents = []
        for (let at = dirname(pin.path);; at = dirname(at)) {
          const info = await lstat(at, { bigint: true }); id.check()
          if (!info.isDirectory() || info.isSymbolicLink()) fail('SOURCE_CHANGED')
          parents.push({ path: at, info })
          if (at === dirname(at)) break
        }
        if (await realpath(pin.path) !== pin.path) fail('SOURCE_CHANGED')
        const before = await lstat(pin.path, { bigint: true }); id.check()
        const keys = ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'mode', 'uid', 'nlink'] as const
        if (!before.isFile() || before.nlink !== 1n || typeof process.geteuid !== 'function' || before.uid !== BigInt(process.geteuid())
          || (before.mode & 0o022n) !== 0n || asText && before.size > 2n * 1024n * 1024n) fail('INVALID_RENDER_FACTS')
        const fd = await open(pin.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
        try {
          const opened = await fd.stat({ bigint: true }); id.check()
          if (keys.some(key => opened[key] !== before[key])) fail('SOURCE_CHANGED')
          const digest = createHash('sha256'), chunks: Buffer[] = []
          let bytesRead = 0n
          const chunksFromFile: AsyncIterable<Buffer> = fd.createReadStream({ autoClose: false, start: 0 })
          for await (const chunk of chunksFromFile) {
            id.check(); bytesRead += BigInt(chunk.length)
            if (bytesRead > before.size) fail('SOURCE_CHANGED')
            digest.update(chunk); if (asText) chunks.push(Buffer.from(chunk))
          }
          const after = await fd.stat({ bigint: true }), current = await lstat(pin.path, { bigint: true }); id.check()
          if (bytesRead !== before.size || digest.digest('hex') !== pin.sha256 || keys.some(key => after[key] !== before[key] || current[key] !== before[key])
            || await realpath(pin.path) !== pin.path) fail('SOURCE_CHANGED')
          for (const parent of parents) {
            const now = await lstat(parent.path, { bigint: true }); id.check()
            if (!now.isDirectory() || ['dev', 'ino', 'mode', 'uid'].some(key => now[key as 'dev'] !== parent.info[key as 'dev'])) fail('SOURCE_CHANGED')
          }
          return asText ? new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks)) : undefined
        } finally { await fd.close(); id.check() }
      }
      if (artifacts.some(item => ['editing/loudness-codec-probe.mp4','editing/loudness-codec-probe.mov'].includes(item.path))) fail('INVALID_RENDER_FACTS')
      const audio = object(data.audio) ? data.audio : {}, loudness = object(audio.loudness) ? audio.loudness : {}
      if (object(loudness.codecPeakCalibration)) {
        const codec = loudness.codecPeakCalibration
        if (typeof codec.probePath !== 'string' || typeof codec.probeSha256 !== 'string') fail('INVALID_RENDER_FACTS')
        await readInternal({ path: codec.probePath, sha256: codec.probeSha256 })
      }
      verifyAudioTailGraph(data, input, await readInternal(graph, true), commands, pauseWords)
    }
    const comparison = data.comparison
    if (!object(comparison) || !Array.isArray(data.segments) || !object(data.after)
      || !finiteRange(data.after.durationSeconds, .001, Number.MAX_SAFE_INTEGER)) fail('INVALID_RENDER_FACTS')
    const targets = input.snapshot.targets.filter(target => target.kind === 'subtitle'), integrated = data.integratedSubtitle
    if (!targets.length) {
      if (single.subtitle !== null || integrated !== null || qcFile.subtitle !== null || qcFile.subtitle_sync_status !== 'NOT_APPLICABLE') fail('INVALID_RENDER_FACTS')
      return data
    }
    const [target] = targets
    if (targets.length !== 1 || !target || !object(integrated) || integrated.status !== 'RENDERED_LOCAL' || integrated.videoSha256 !== video.sha256
      || canonicalJson(integrated.binding) !== canonicalJson(snapshotBinding(input, target, digest))
      || canonicalJson(single.subtitle) !== canonicalJson(integrated.finalSubtitles)
      || canonicalJson(qcFile.subtitle) !== canonicalJson(single.subtitle) || qcFile.subtitle_sync_status !== 'NOT_VERIFIED'
      || !Array.isArray(integrated.cues) || integrated.cues.length > 10000 || !object(integrated.sequence)) fail('INVALID_RENDER_FACTS')
    const subtitlePin = await internalPin(single.subtitle)
    const declared = artifacts.filter(item => item.kind === 'transcript' && item.role === 'final-subtitle')
    const [subtitle] = declared
    if (declared.length !== 1 || !subtitle || resolve(input.outputRoot, subtitle.path) !== subtitlePin.path || subtitle.sha256 !== subtitlePin.sha256) fail('INVALID_RENDER_FACTS')
    const subtitles = await this.evidenceJson(subtitlePin, id), mapping = data.subtitleMap
    const wavs = artifacts.filter(item => item.kind === 'audio' && item.role === 'edited-analysis')
    const mapped = artifacts.filter(item => item.kind === 'transcript' && item.role === 'mapped-transcript')
    const [wav] = wavs, [mappedArtifact] = mapped
    if (wavs.length !== 1 || mapped.length !== 1 || !wav || !mappedArtifact || !object(mapping)
      || !Array.isArray(mapping.before) || !Array.isArray(mapping.after)
      || !Array.isArray(mapping.wordIndices) || mapping.after.length > 20000 || canonicalJson(mapping.originalTranscripts) !== canonicalJson(input.content.transcripts ?? [])) fail('INVALID_RENDER_FACTS')
    const mappedPin = { path: resolve(input.outputRoot, mappedArtifact.path), sha256: mappedArtifact.sha256 }
    const transcript = await this.evidenceJson(mappedPin, id)
    const transcriptSource = transcript[subtitleEvidenceSourceField]
    const allWords: unknown[] = mapping.after
    const isScriptInferred = (value: unknown) => object(value) && value[subtitleEvidenceSourceField] === 'SCRIPT_INFERRED'
    const isMapped = (word: unknown): boolean => {
      if (!object(word)) fail('INVALID_RENDER_FACTS')
      return !isScriptInferred(word)
    }
    const mappedAfter = allWords.filter(isMapped)
    const transcriptSegments: unknown[] = Array.isArray(transcript.segments) ? transcript.segments : [{ words: transcript.words }]
    const mappedSegments = transcriptSegments.filter(segment => !isScriptInferred(segment))
      .map(segment => object(segment) ? subtitleContentFields(segment) : segment)
    if (mapping.before.length !== mappedAfter.length || mapping.wordIndices.length !== mappedAfter.length) fail('INVALID_RENDER_FACTS')
    if (input.content.subtitleCues?.length && (transcriptSource !== 'AUTHORED_TIMED_SUBTITLES_NOT_ASR'
      || transcript.asr_run !== false || canonicalJson(transcript.authored_cues) !== canonicalJson(input.content.subtitleCues)
      || input.content.transcripts?.length || input.content.wav || input.subtitleRevision)) fail('INVALID_RENDER_FACTS')
    if (!object(transcript.source) || transcript.source.sha256 !== wav.sha256
      || canonicalJson(transcript.words) !== canonicalJson(mapping.after)
      || canonicalJson(mapping.derivedTranscripts) !== canonicalJson([mappedPin])
      || subtitles.schemaVersion !== 1 || subtitles.status !== 'SUBTITLE_DATA_NOT_QC'
      || canonicalJson(subtitles.binding) !== canonicalJson(integrated.binding) || subtitles.videoSha256 !== video.sha256
      || subtitles.wavSha256 !== wav.sha256 || canonicalJson(subtitles.transcripts) !== canonicalJson([mappedPin])
      || canonicalJson(subtitles.words) !== canonicalJson(mapping.after) || subtitles.subtitleSemantic !== 'UNVERIFIED'
      || subtitles.readability !== 'UNVERIFIED' || !Array.isArray(subtitles.cues) || subtitles.cues.length !== integrated.cues.length) fail('INVALID_RENDER_FACTS')
    const syntheticPreview = syntheticSubtitlePreview(input)
    if (!syntheticPreview && (transcript.synthetic === true || ['SYNTHETIC_PREVIEW_NOT_ASR', 'SYNTHETIC_TRANSCRIPT_NOT_ASR'].includes(String(transcriptSource)))) fail('INVALID_RENDER_FACTS')
    if (syntheticPreview) {
      const before = data.before, clock = input.snapshot.ingest?.clock
      const receipt = input.snapshot.ingest?.normalization.receipt, pcm = object(receipt) ? receipt.audioEvidence : undefined
      if (!object(before) || !clock || !object(pcm) || transcript.synthetic !== true || transcript.asr_run !== false
        || transcriptSource !== 'LOCAL_EDIT_FROM_BOUND_TRANSCRIPT_NOT_NEW_ASR'
        || !Array.isArray(data.warnings) || !data.warnings.includes('SYNTHETIC_PREVIEW_NOT_ASR')
        || before.durationSeconds !== clock.frameCount / fps || !Number.isSafeInteger(before.audioSamples)
        || !finiteRange(before.audioSamples, 1, 19200001) || !Number.isSafeInteger(pcm.sampleFrames)
        || !finiteRange(pcm.sampleFrames, 1, Number.MAX_SAFE_INTEGER) || !finiteRange(pcm.nativeAudioRate, 8000, 192000)
        || Math.abs(before.audioSamples - pcm.sampleFrames * 16000 / pcm.nativeAudioRate) > 1) fail('INVALID_RENDER_FACTS')
      const end = Math.min(before.audioSamples / 16000, before.durationSeconds)
      if (end <= .1) fail('INVALID_RENDER_FACTS')
      const words = [{ word: input.content.subtitleText || '字幕样式预览', start: Math.min(.15, end / 4), end: end * .9 }]
      originalWords.push(...words)
      originalDocuments.push({ words, segments: [{ words }] })
    }
    let expectedIndices = originalWords.map((_word, index) => index)
    if (input.subtitleRevision) {
      exact(input.subtitleRevision, ['originalMaster', 'baseTranscriptRefs', 'replacements'])
      if (canonicalJson(input.subtitleRevision.originalMaster) !== canonicalJson({ path: input.source.path, sha256: input.source.sha256 })
        || canonicalJson(input.subtitleRevision.baseTranscriptRefs) !== canonicalJson(input.content.transcripts)
        || !Array.isArray(input.subtitleRevision.replacements) || !input.subtitleRevision.replacements.length
        || input.subtitleRevision.replacements.length > 1000) fail('INVALID_RENDER_FACTS')
      const indices = new Set<number>()
      for (const change of input.subtitleRevision.replacements) {
        exact(change, ['wordIndex', 'text'])
        if (!Number.isSafeInteger(change.wordIndex) || change.wordIndex < 0 || change.wordIndex >= originalWords.length
          || indices.has(change.wordIndex) || typeof change.text !== 'string' || !change.text.trim()
          || Array.from(change.text).length > 120 || /[\u0000-\u001f\u007f]/u.test(change.text)) fail('INVALID_RENDER_FACTS')
        indices.add(change.wordIndex)
      }
    }
    if (input.clip) {
      const start = Math.ceil(input.clip.startSeconds * fps - 1e-8) / fps, end = Math.floor(input.clip.endSeconds * fps + 1e-8) / fps
      if (!object(data.clip) || canonicalJson(data.clip.requested) !== canonicalJson(input.clip)
        || data.clip.actualStartSeconds !== start || data.clip.actualEndSeconds !== end) fail('INVALID_RENDER_FACTS')
      expectedIndices = expectedIndices.filter((index) => {
        const word = originalWords[index] ?? fail('INVALID_RENDER_FACTS')
        return (word.start as number) >= start && (word.end as number) <= end
      })
    }
    if (input.editing?.selection) {
      const receipt = input.snapshot.ingest?.normalization.receipt
      const clockEvidence = object(receipt) ? receipt.workingClockEvidence : undefined
      const frames = object(clockEvidence) ? clockEvidence.frameCount : undefined
      if (typeof frames !== 'number' || !Number.isSafeInteger(frames) || frames <= 0) fail('INVALID_RENDER_FACTS')
      const selected = editingSelectionFrames(
        input.editing.selection,
        fps,
        input.clip ? Math.ceil(input.clip.startSeconds * fps - 1e-8) : 0,
        input.clip ? Math.floor(input.clip.endSeconds * fps + 1e-8) : frames,
      )
      const speech = input.editing.selection.mode === 'keep-words'
        ? input.editing.selection.ranges.map((r): [number, number] => [r.startSeconds, r.endSeconds])
        : selected.map(([from, to]): [number, number] => [from / fps, to / fps])
      if(input.editing.selection.mode === 'keep-words' && originalWords.some(w => speech.some(([a,b]) => [a,b].some(time => (w.start as number) < time && time < (w.end as number)))))fail('INVALID_RENDER_FACTS')
      expectedIndices = expectedIndices.filter((index) => {
        const word = originalWords[index] ?? fail('INVALID_RENDER_FACTS')
        return speech.some(([a,b]) => (word.start as number) >= a && (word.end as number) <= b)
      })
    }
    if (canonicalJson(mapping.wordIndices) !== canonicalJson(expectedIndices)
      || (getStyle(input.snapshot.styles, target) as { enabled?: boolean }).enabled
        && expectedIndices.length && !integrated.cues.length) fail('INVALID_RENDER_FACTS')
    let previousIndex = -1
    for (const [index, wordIndex] of expectedIndices.entries()) {
      if (!Number.isSafeInteger(wordIndex) || wordIndex <= previousIndex || wordIndex >= originalWords.length) fail('INVALID_RENDER_FACTS')
      previousIndex = wordIndex
      const before = originalWords[wordIndex] ?? fail('INVALID_RENDER_FACTS')
      const after: unknown = mappedAfter[index]
      if (canonicalJson(mapping.before[index]) !== canonicalJson(before) || !finiteRange(before.start, 0, Number.MAX_SAFE_INTEGER)
        || !finiteRange(before.end, before.start, Number.MAX_SAFE_INTEGER)) fail('INVALID_RENDER_FACTS')
      const segments = data.segments.filter(segment => object(segment)
        && before.start as number >= (segment.sourceStartSeconds as number) - 1e-8
        && before.end as number <= (segment.sourceEndSeconds as number) + 1e-8) as Record<string, number>[]
      const [segment] = segments
      const sourceStart = segment?.sourceStartSeconds, outputStart = segment?.outputStartSeconds
      if (segments.length !== 1 || typeof sourceStart !== 'number' || typeof outputStart !== 'number') fail('INVALID_RENDER_FACTS')
      const speed = input.editing?.speed ?? 1, shift = sourceStart - outputStart
      const replacement = input.subtitleRevision?.replacements.find(item => item.wordIndex === wordIndex)?.text
      if (canonicalJson(after) !== canonicalJson({ ...before, ...(replacement === undefined ? {} : { word: replacement }), start: speed === 1 ? before.start - shift : (before.start - sourceStart) / speed + outputStart, end: speed === 1 ? before.end - shift : (before.end - sourceStart) / speed + outputStart })) fail('INVALID_RENDER_FACTS')
    }
    if(input.snapshot.dialoguePlan){
      const plan=input.snapshot.dialoguePlan, dialogue=plan.dialogue
      if(!dialogue||canonicalJson(transcript.dialogue_plan)!==canonicalJson(plan))fail('INVALID_RENDER_FACTS')
      const afterWords=mappedAfter as { word:string;start:number;end:number }[]
      const byOriginal=new Map(expectedIndices.map((original,index)=>[original,afterWords[index]]))
      const expectedSegments=dialogue.sentences.map((sentence)=>{
        const words: typeof afterWords=[]
        for(let index=sentence.firstWordIndex;index<=sentence.lastWordIndex;index++){
          const word=byOriginal.get(index);if(word)words.push(word)
        }
        const first = words[0], last = words.at(-1)
        return first && last ? { words, text: words.map(w => w.word).join(''), start: first.start, end: last.end } : null
      }).filter(Boolean)
      if(canonicalJson(mappedSegments)!==canonicalJson(expectedSegments))fail('INVALID_RENDER_FACTS')
    }
    if(input.subtitleDisplay){
      if(!input.snapshot.dialoguePlan){
        const retained=new Map(expectedIndices.map((original,index)=>[original,mappedAfter[index]]))
        const segments: Record<string,unknown>[]=[]
        let offset=0
        for(const document of originalDocuments){
          const sourceSegments=document.segments??[{ words:document.words }]
          if(!Array.isArray(sourceSegments))fail('INVALID_RENDER_FACTS')
          for(const segment of sourceSegments){
            if(!object(segment)||!Array.isArray(segment.words))fail('INVALID_RENDER_FACTS')
            const words: Record<string,unknown>[]=[]
            for(let i=0;i<segment.words.length;i++){const word=retained.get(offset++);if(word!==undefined){if(!object(word))fail('INVALID_RENDER_FACTS');words.push(word)}}
            const first = words[0], last = words.at(-1)
            if (first && last) segments.push({ ...segment,words,
              ...(Object.hasOwn(segment,'text')?{ text:words.map(word=>word.word).join('') }:{}),
              ...(Object.hasOwn(segment,'start')?{ start:first.start }:{}),
              ...(Object.hasOwn(segment,'end')?{ end:last.end }:{}) })
          }
        }
        if(offset!==originalWords.length||canonicalJson(transcript.segments)!==canonicalJson(segments))fail('INVALID_RENDER_FACTS')
      }
      if(!Array.isArray(integrated.measurements))fail('INVALID_RENDER_FACTS')
      const integratedCues: unknown[]=integrated.cues
      const originalDisplayPositions=new Map<number,number>()
      let originalDisplayIndex=0
      allWords.forEach((word,index)=>{if(isMapped(word))originalDisplayPositions.set(index,originalDisplayIndex++)})
      const hasInsertedWords = mapping.after.length !== mappedAfter.length
      const originalCues = integratedCues.filter(cue => !isScriptInferred(cue)).map((cue)=>{
        // Ordinary renderers already record original (pre-cut) indices. Only an inserted
        // script cue can shift indices in the augmented evidence document.
        if(!hasInsertedWords||!object(cue)||!object(cue.display)||!Array.isArray(cue.display.sourceIndices))return cue
        return { ...cue,display:{ ...cue.display,sourceIndices:cue.display.sourceIndices.map((index: unknown)=>typeof index === 'number' ? originalDisplayPositions.get(index) : undefined) } }
      })
      const measurements: unknown[] = integrated.measurements
      const originalMeasurements = measurements.filter((_measurement, index) => !isScriptInferred(integratedCues[index]))
        .map((measurement, index) => object(measurement) ? { ...measurement, cue: index + 1 } : measurement)
      verifySubtitleDisplay(
        input,
        target,
        [{ ...transcript,words:mappedAfter,segments:mappedSegments }],
        expectedIndices,
        originalCues,
        originalMeasurements,
      )
    }
    for(const word of mapping.after)if(object(word)&&Array.isArray(word.layers)){
      const cue: unknown=integrated.cues.find(c=>object(c)&&c.start===word.start&&c.end===word.end&&c.text===word.word)
      if(!object(cue)||canonicalJson(cue.layers)!==canonicalJson(word.layers))fail('INVALID_RENDER_FACTS')
    }
    const sequence = integrated.sequence
    await internalPin(sequence)
    if (Object.hasOwn(sequence, 'overlayBounds')) {
      const bounds = sequence.overlayBounds
      if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isSafeInteger)
        || bounds[0] < 0 || bounds[1] < 0 || bounds[2] > video.width || bounds[3] > video.height
        || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) fail('INVALID_RENDER_FACTS')
    }
    if (sequence.overlayCount !== Number(integrated.cues.length > 0) || sequence.cueInputCount !== Number(integrated.cues.length > 0)
      || sequence.interval !== 'start<=frameTime<end' || sequence.frameRate !== technical.frameRate) fail('INVALID_RENDER_FACTS')
    const base = dirname(subtitlePin.path)
    // Frame-duration division and subtracting the source offset can differ by a few ULPs.
    const subtitleEnd = data.after.durationSeconds + Number.EPSILON * Math.max(1, data.after.durationSeconds) * 4
    for (const [index, cue] of integrated.cues.entries()) {
      if (!object(cue) || !safeText(cue.png) || !within(base, cue.png) || typeof cue.png_sha256 !== 'string'
        || !finiteRange(cue.start, 0, subtitleEnd) || !finiteRange(cue.end, cue.start, subtitleEnd)
        || canonicalJson(subtitles.cues[index]) !== canonicalJson({ ...cue, png: relative(base, cue.png) })) fail('INVALID_RENDER_FACTS')
      await internalPin({ path: cue.png, sha256: cue.png_sha256 })
    }
    // The graph's bytes are pinned; process/command evidence is checked by the delivery technical validator.
    void graph
    return data
  }
  private async verifySubtitleFacts(
    measurements: unknown,
    artifacts: Artifact[],
    input: RendererInput,
    requestSha256: string,
    id: Identity,
    requiredTargets: Target[] = input.snapshot.targets,
    commands?: unknown,
  ): Promise<void> {
    boundedJson(measurements)
    if (!object(measurements) || !Array.isArray(measurements.targets) || measurements.targets.length > 10) fail('INVALID_RENDER_FACTS')
    const seen = new Set<string>()
    for (const row of measurements.targets) {
      if (!object(row) || !object(row.target) || !object(row.canvas)) fail('INVALID_RENDER_FACTS')
      const canvas = row.canvas
      const key = canonicalJson(row.target), target = input.snapshot.targets.find(target => canonicalJson(target) === key)
        ?? (row.target.kind === 'editing' && Object.keys(row.target).length === 1 && (input.editing || input.clip || input.subtitleRevision) ? { kind: 'editing' as const } : undefined)
      if (!target || seen.has(key) || !artifacts.some(artifact => artifact.width === canvas.width && artifact.height === canvas.height && (target.kind === 'cover'
        ? artifact.kind === 'cover' && artifact.platform === target.platform && artifact.orientation === target.orientation
        : target.kind === 'editing' ? editedArtifact(artifact) : artifact.kind === 'video' && artifact.role !== 'edited-master'))) fail('INVALID_RENDER_FACTS')
      if (target.kind === 'cover') verifyCoverMeasurement(row, input, target)
      seen.add(key)
    }
    if (requiredTargets.some(target => target.kind === 'cover' && !seen.has(canonicalJson(target)))) fail('INVALID_RENDER_FACTS')
    const rows = measurements.targets.filter(row => object(row) && object(row.target) && row.target.kind === 'subtitle')
    if (artifacts.some(artifact => artifact.renderGraphVersion === 1)) {
      const evidence = await this.singleFinalEvidence(artifacts, input, requestSha256, id, commands)
      const subtitle = evidence.integratedSubtitle
      for (const row of rows) {
        if (!object(row) || !object(subtitle) || canonicalJson(row.subtitle) !== canonicalJson(subtitle.measurements)
          || canonicalJson(row.encoding) !== canonicalJson(evidence.encoding)) fail('INVALID_RENDER_FACTS')
      }
      if (requiredTargets.some(target => target.kind === 'subtitle') && rows.length !== 1) fail('INVALID_RENDER_FACTS')
      return
    }
    for (const row of rows) {
      if (!object(row) || row.subtitle === undefined) continue
      const target = input.snapshot.targets.find(target => canonicalJson(target) === canonicalJson(row.target))
      const qc = artifacts.filter(artifact => artifact.kind === 'receipt' && artifact.role === 'subtitle-qc')
      const [file] = qc
      if (!target || target.kind !== 'subtitle' || qc.length !== 1 || !file) fail('INVALID_RENDER_FACTS')
      const base = dirname(resolve(input.outputRoot, file.path))
      const timeline = await this.evidenceJson({ ...file, path: resolve(input.outputRoot, file.path) }, id)
      const binding = snapshotBinding(input, target, requestSha256)
      if (timeline.status !== 'RENDERED_LOCAL' || timeline.renderStatus !== 'RENDERED_AND_DECODED'
        || canonicalJson(timeline.binding) !== canonicalJson(binding)
        || canonicalJson(timeline.settings) !== canonicalJson(getStyle(input.snapshot.styles, target))
        || canonicalJson(timeline.runtime) !== canonicalJson(input.runtime)
        || canonicalJson(timeline.measurements) !== canonicalJson(row.subtitle)
        || canonicalJson(timeline.decode) !== canonicalJson(row.decode) || canonicalJson(timeline.dimensions) !== canonicalJson(row.canvas)
        || !object(timeline.video) || !Array.isArray(timeline.transcripts) || !object(timeline.finalSubtitles) || !Array.isArray(timeline.cues)) fail('INVALID_RENDER_FACTS')
      const master = artifacts.find(artifact => artifact.role === 'edited-master')
      const source = master ? { path: resolve(input.outputRoot, master.path), sha256: master.sha256 } : input.source
      if (timeline.video.path !== source.path || timeline.video.sha256 !== source.sha256) fail('INVALID_RENDER_FACTS')
      await pinnedFile(source, !master); id.check()
      const wav = artifacts.find(artifact => artifact.kind === 'audio' && artifact.role === 'edited-analysis')
      const wavPin = wav ? { path: resolve(input.outputRoot, wav.path), sha256: wav.sha256 } : input.content.wav
      if (!wavPin || timeline.wav_sha256 !== wavPin.sha256) fail('INVALID_RENDER_FACTS')
      await this.pinnedContentFile(wavPin); id.check()
      const mapped = artifacts.filter(artifact => artifact.kind === 'transcript' && artifact.role === 'mapped-transcript')
      const transcripts = mapped.length
        ? mapped.map(artifact => ({ path: resolve(input.outputRoot, artifact.path), sha256: artifact.sha256 }))
        : input.content.transcripts ?? []
      if (canonicalJson(timeline.transcripts) !== canonicalJson(transcripts)) fail('INVALID_RENDER_FACTS')
      for (const pin of transcripts) { await this.pinnedContentFile(pin); id.check() }
      const displayDocuments: Record<string,unknown>[]=[]
      if (input.subtitleDisplay) {
        if (mapped.length) fail('INVALID_RENDER_FACTS')
        if (input.subtitleDisplay.basis === 'AUTHORED_CUES') {
          const authored = input.content.subtitleCues
          if (!authored?.length) fail('INVALID_RENDER_FACTS')
          const words = authored.map(({ text, start, end, layers }) => ({
            word: text, start, end, ...(layers === undefined ? {} : { layers }),
          }))
          displayDocuments.push({ words, segments: words.map(word => ({ words: [word] })) })
        } else {
          for (const pin of transcripts) displayDocuments.push(await this.evidenceJson(pin, id))
        }
      }
      const subtitle = timeline.finalSubtitles
      if (!safeText(subtitle.path) || isAbsolute(subtitle.path) || typeof subtitle.sha256 !== 'string') fail('INVALID_RENDER_FACTS')
      const subtitlePath = resolve(base, subtitle.path)
      const declared = artifacts.find(artifact => resolve(input.outputRoot, artifact.path) === subtitlePath && artifact.sha256 === subtitle.sha256 && artifact.kind === 'transcript' && artifact.role === 'final-subtitle')
      if (!declared) fail('INVALID_RENDER_FACTS')
      const data = await this.evidenceJson({ ...declared, path: subtitlePath }, id)
      if (canonicalJson(data.binding) !== canonicalJson(binding) || canonicalJson(data.transcripts) !== canonicalJson(transcripts)
        || data.wavSha256 !== wavPin.sha256 || data.subtitleSemantic !== 'UNVERIFIED' || data.readability !== 'UNVERIFIED'
        || !Array.isArray(data.cues) || data.cues.length !== timeline.cues.length || !Array.isArray(timeline.artifacts)) fail('INVALID_RENDER_FACTS')
      if (input.subtitleDisplay) {
        const words = displayDocuments.flatMap((document): unknown[] => {
          if (!Array.isArray(document.words)) fail('INVALID_RENDER_FACTS')
          return document.words
        })
        verifySubtitleDisplay(input,target,displayDocuments,words.map((_word,index)=>index),timeline.cues,timeline.measurements)
      }
      for (const [index, cue] of timeline.cues.entries()) {
        if (!object(cue) || !safeText(cue.png) || !within(base, cue.png) || typeof cue.png_sha256 !== 'string'
          || canonicalJson(subtitleContentFields(data.cues[index] as Record<string, unknown>)) !== canonicalJson(subtitleContentFields({ ...cue, png: relative(base, cue.png) }))) fail('INVALID_RENDER_FACTS')
        await pinnedFile({ path: cue.png, sha256: cue.png_sha256 }); id.check()
      }
      const videos = timeline.artifacts.filter(artifact => object(artifact) && artifact.kind === 'video')
      const firstVideo: unknown = videos[0]
      if (videos.length !== 1 || !object(firstVideo) || !safeText(firstVideo.path) || !object(timeline.decode)) fail('INVALID_RENDER_FACTS')
      const videoPath = firstVideo.path, videoSha256 = firstVideo.sha256
      const output = artifacts.find(artifact => artifact.kind === 'video' && artifact.role !== 'edited-master'
        && resolve(input.outputRoot, artifact.path) === resolve(base, videoPath) && artifact.sha256 === videoSha256)
      if (!output || timeline.decode.outputSha256 !== output.sha256) fail('INVALID_RENDER_FACTS')
    }
  }
  private async mediaFailure(
    error: unknown,
    input: RendererInput,
    id: Identity,
    caller?: Caller,
    access?: (verifyBytes?: boolean) => Promise<void>,
    producerOperationId?: string, historicalProducer?: Pick<AsrSelection, 'rendererIdentity' | 'runtime'>,
  ): Promise<JsonValue | undefined> {
    if (!object(error) && !(error instanceof Error)) return
    const details = (error as { details?: unknown }).details
    if (!object(details) || !object(details.renderFailure)) return
    const failure = details.renderFailure, stages = details.mediaStages ?? []
    if (input.mode !== 'final' || failure.status !== 'FAILED_NOT_ACCEPTED' || !safeText(failure.code) || !/^[A-Z][A-Z0-9_]{0,159}$/u.test(failure.code)
      || typeof failure.message !== 'string' || !safeText(failure.stage) || failure.snapshotId !== input.snapshot.id || failure.snapshotSha256 !== input.snapshot.sha256
      || failure.requestSha256 !== this.bindings.requestSha256(input) || typeof failure.requestFileSha256 !== 'string'
      || !Array.isArray(stages) || stages.length > 32) fail('INVALID_RENDER_EVIDENCE')
    const requestSha256 = this.bindings.requestSha256(input)
    await this.verifyRequest(input, requestSha256, failure.requestFileSha256, id, caller, access, producerOperationId, historicalProducer)
    const failurePin = await this.evidence(failure, input, 'render-failure.json', id)
    const completed: Target[] = [], verified: JsonValue[] = []
    let previous: Artifact[] = []
    for (const [index, stage] of stages.entries()) {
      if (!object(stage) || stage.schemaVersion !== 1 || stage.status !== 'RENDERED_LOCAL' || stage.mode !== input.mode
        || stage.snapshotId !== input.snapshot.id || stage.snapshotSha256 !== input.snapshot.sha256
        || stage.sourceSha256 !== input.source.sha256
        || stage.requestSha256 !== requestSha256 || stage.requestFileSha256 !== failure.requestFileSha256 || stage.asrAccuracy !== 'UNVERIFIED'
        || !object(stage.target) || !Array.isArray(stage.artifacts) || !object(stage.measurements) || !Array.isArray(stage.warnings)
        || stage.warnings.length > 1000) fail('INVALID_RENDER_EVIDENCE')
      if (stage.warnings.some((warning) => {
        if (typeof warning === 'string') return warning.length > 4096
        if (!object(warning)) return true
        if (warning.code === 'TEXT_FONT_FITTED') {
          return Object.keys(warning).sort().join(',') !== 'code,from,role,to'
            || warning.role !== 'title' && warning.role !== 'subtitle'
            || !Number.isSafeInteger(warning.from) || !finiteRange(warning.from, 1, Number.MAX_SAFE_INTEGER)
            || !Number.isSafeInteger(warning.to) || !finiteRange(warning.to, 1, Number.MAX_SAFE_INTEGER)
            || warning.to >= warning.from
        }
        if (warning.code === 'TEXT_SAFE_INSET_EXCEEDED' || warning.code === 'TEXT_MAX_WIDTH_EXCEEDED') {
          if (Object.keys(warning).sort().join(',') !== 'bounds,code,role'
            || warning.role !== 'title' && warning.role !== 'subtitle' || !Array.isArray(warning.bounds)
            || warning.bounds.length !== 4) return true
          const bounds: unknown[] = warning.bounds
          const [left, top, right, bottom] = bounds
          return !finiteRange(left, 0, 4096) || !finiteRange(top, 0, 4096)
            || !finiteRange(right, 0, 4096) || !finiteRange(bottom, 0, 4096) || left > right || top > bottom
        }
        return Object.keys(warning).some(key => !['code', 'target'].includes(key))
          || warning.code !== 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD' || !object(warning.target)
          || warning.target.kind !== 'cover' || warning.target.orientation !== 'horizontal'
          || !['wechat_channels', 'kuaishou'].includes(String(warning.target.platform))
          || !input.snapshot.targets.some(target => canonicalJson(target) === canonicalJson(warning.target))
      })) fail('INVALID_RENDER_EVIDENCE')
      const target = input.snapshot.targets.find(target => canonicalJson(target) === canonicalJson(stage.target))
        ?? (stage.target.kind === 'editing' && Object.keys(stage.target).length === 1 && (input.editing || input.clip || input.subtitleRevision) ? { kind: 'editing' as const } : undefined)
      if (!target || completed.some(item => canonicalJson(item) === canonicalJson(target))
        || canonicalJson(stage.binding) !== canonicalJson(snapshotBinding(input, target, requestSha256))) fail('INVALID_RENDER_EVIDENCE')
      const pin = await this.evidence(stage, input, `render-stage-${String(index + 1).padStart(2, '0')}.json`, id)
      const artifacts = stage.artifacts as Artifact[]
      completed.push(target)
      await this.verifyArtifacts(artifacts, input, completed, id, stage.commands)
      if (!artifacts.some(artifact => target.kind === 'cover' ? artifact.kind === 'cover' && artifact.platform === target.platform && artifact.orientation === target.orientation
        : target.kind === 'editing' ? editedArtifact(artifact) : artifact.kind === 'video' && artifact.role !== 'edited-master')
        || previous.some(artifact => !artifacts.some(item => canonicalJson(item) === canonicalJson(artifact)))) fail('INVALID_RENDER_EVIDENCE')
      await this.verifySubtitleFacts(stage.measurements, artifacts, input, requestSha256, id, completed, stage.commands)
      previous = artifacts
      verified.push(boundedJson({ ...stage, evidence: pin }))
    }
    if (access) await access(); else await this.inputAccess(input, id, caller)
    return boundedJson({ outputRoot: input.outputRoot,
      snapshot: { id: input.snapshot.id, sha256: input.snapshot.sha256, path: 'snapshot.json', file_sha256: sha(canonicalJson(input.snapshot)) },
      requestSha256, requestFileSha256: failure.requestFileSha256, failure: { ...failure, evidence: failurePin }, stages: verified })
  }
  private async preview(request: Extract<VideoSettingsRequest, { action: 'preview' }>, id: Identity, caller: Caller | undefined, signal: AbortSignal): Promise<Payload> {
    const ownerCheck = id.check; id = { ...id, check: () => { ownerCheck(); signal.throwIfAborted() } }
    const caps = await this.bindings.capabilities(); id.check()
    const previewId = randomUUID(), requestId = randomUUID()
    const selected = await this.store.update(id.ownerKey, id.check, async (state) => {
      const draft = this.draft(state, request.ref, caller)
      if (draft.target.kind === 'generation') fail('GENERATION_INSPECT_ONLY')
      const task = draft.task ? await this.task(state, id, draft.task, caller) : undefined
      const base = task ? await this.taskStyles(task, id, caller, undefined, [draft.target]) : memberDefaults(state)
      let styles = clone(base.styles)
      if (task) for (const [key, style] of Object.entries(task.overrides)) styles = setStyle(styles, targetFromKey(key), style)
      styles = setStyle(styles, draft.target, draft.style)
      executionAudio(styles)
      if (draft.target.kind === 'editing') assertOriginalColor(styles, [draft.target])
      draft.previewRequestId = requestId
      return { draft: clone(draft), styles, defaultsRevision: base.revision, state: clone(state) }
    })
    if (selected.draft.target.kind === 'editing' && (!request.source || 'sampleId' in request.source)) fail('EDIT_WORD_TIMELINE_REQUIRED')
    const ratio = selected.draft.target.kind === 'subtitle' ? selected.draft.target.ratio ?? '9:16' : undefined
    const subtitleSampleId = ratio === '9:16' ? 'classic-subtitle-sample' : ratio ? `classic-subtitle-sample-${ratio.replace(':', 'x')}` : undefined
    const sourceRequest = request.source ?? { sampleId: subtitleSampleId ?? caps.samples.find(sample => sample.source.kind === 'image')?.sampleId ?? '' }
    if (subtitleSampleId && 'sampleId' in sourceRequest && sourceRequest.sampleId !== subtitleSampleId) fail('SUBTITLE_SAMPLE_RATIO_MISMATCH')
    let source = await this.source(selected.state, sourceRequest, id, caps, caller, selected.draft.task?.sessionId,
      (source) => { assertOriginalColor(selected.styles, [selected.draft.target], source.kind) })
    if (selected.draft.target.kind === 'cover' && source.kind === 'video' && source.frameSeconds === undefined) source.frameSeconds = 0
    let content = await this.content(request.content, id, caller, sourceRequest, caps)
    const originalPreviewSource = clone(source)
    const verifyPreviewBinding = async (expected: SourceFile): Promise<void> => {
      const state = await this.store.read(id.ownerKey, id.check)
      const draft = this.draft(state, request.ref, caller)
      if (draft.previewRequestId !== requestId) fail('PREVIEW_STALE')
      if ('sourceId' in sourceRequest) {
        const saved = await this.authorizedSource(state, sourceRequest.sourceId, id, caller,
          selected.draft.task?.sessionId ?? caller?.sessionId, false)
        if (saved.path !== expected.path || saved.sha256 !== expected.sha256) fail('SOURCE_NOT_AUTHORIZED')
      }
    }
    const sourceInspection = await this.bindings.inspectSource(source, { signal, assertCurrent: () => new Promise<void>((resolve) => {
      id.check(); signal.throwIfAborted(); if (caller) this.owned(id, caller.sessionId)
      resolve()
    }) }); id.check(); signal.throwIfAborted()
    let ingest: MediaIngest | undefined
    if (source.kind === 'video') {
      const original = { kind:'video' as const,path:source.path,sha256:source.sha256 }
      const assertCurrent = async (): Promise<void> => {
        id.check(); signal.throwIfAborted(); if (caller) this.owned(id, caller.sessionId)
        await verifyPreviewBinding(original)
      }
      ingest = await this.bindings.prepareIngest(
        original,
        { signal,assertCurrent,durationSeconds:sourceInspection?.durationSeconds ?? fail('EDIT_INGEST_CONTRACT_INVALID'),operationId:previewId },
      )
      source = { ...clone(ingest.workingSource), ...(source.frameSeconds === undefined ? {} : { frameSeconds:source.frameSeconds }) }
    }
    const readPreviewDisplay = this.bindings.readTaskDisplayInputs
    const checkPreviewSource = async (): Promise<void> => {
      id.check(); signal.throwIfAborted()
      await verifyPreviewBinding(originalPreviewSource)
      id.check(); signal.throwIfAborted()
    }
    const previewProof = selected.draft.task ? await readPreviewDisplay?.call(this.bindings,
      { mode:'preview',targets:[clone(selected.draft.target)],task:selected.draft.task,operationId:previewId,source:clone(source),content:clone(content),...(ingest?{ ingest:clone(ingest) }:{}) },
      id.captured,{ signal,assertCurrent:checkPreviewSource }) : null
    if(selected.draft.task&&!readPreviewDisplay)fail('DISPLAY_INPUT_READER_UNAVAILABLE')
    if(previewProof)content=clone(previewProof.content)
    const previewDisplay=previewProof?.subtitleDisplay===undefined?undefined:clone(previewProof.subtitleDisplay)
    const previewProjection=canonicalJson({ content,subtitleDisplay:previewDisplay??null })
    const assertPreviewDisplay=async(previewRenderInput?: RendererInput):Promise<void>=>{
      const check=():void=>{
        id.check();signal.throwIfAborted()
        if(this.bindings.readTaskDisplayInputs!==readPreviewDisplay||
          canonicalJson({ content,subtitleDisplay:previewDisplay??null })!==previewProjection||
          previewRenderInput&&canonicalJson(
            { content:previewRenderInput.content,subtitleDisplay:previewRenderInput.subtitleDisplay??null },
          )!==previewProjection)
          fail('DISPLAY_INPUT_SOURCE_CHANGED')
        previewProof?.check()
      }
      check();await previewProof?.assertCurrent();check()
    }
    await assertPreviewDisplay()
    const fonts = await this.fonts(selected.styles, [selected.draft.target], caps); id.check()
    const editing = await this.editing(
      selected.state,
      selected.styles,
      [selected.draft.target],
      id,
      caller,
      selected.draft.task?.sessionId,
      source.kind,
    )
    const clip = this.clip(request.clip)
    const sourceBinding = 'sourceId' in sourceRequest ? { sourceId: sourceRequest.sourceId } : 'sampleId' in sourceRequest ? { sampleId: sourceRequest.sampleId } : { sessionId: (caller?.sessionId ?? fail('SOURCE_NOT_AUTHORIZED')) }
    const snapshot: RenderSnapshot = { ...(ingest ? { ingest } : sourceInspection ? { sourceInspection } : {}), sourceBinding, operationId: previewId, id: previewId, sha256: '', ownerKey: id.ownerKey, sessionId: selected.draft.task?.sessionId ?? caller?.sessionId ?? '', taskId: selected.draft.task?.taskId ?? 'preview', version: selected.draft.version, defaultsRevision: selected.defaultsRevision, draftRefs: [request.ref], styles: selected.styles, targets: [selected.draft.target], fonts, rendererIdentity: caps.rendererIdentity }
    const { sha256: _sha256, ...unsigned } = snapshot; snapshot.sha256 = styleSha256(unsigned)
    const outputRoot = join(this.store.memberRoot(id.ownerKey), 'previews', previewId)
    await mkdir(outputRoot, { recursive: true, mode: 0o700 }); id.check()
    const input: RendererInput = { schemaVersion: 1, mode: 'preview', snapshot, source, content, ...(previewDisplay===undefined?{}:{ subtitleDisplay:clone(previewDisplay) }), outputRoot, runtime: clone(this.bindings.runtime), ...(editing ? { editing } : {}), ...(clip ? { clip } : {}) }
    try {
      await this.bindings.prepareExecution(input, { signal }); id.check(); signal.throwIfAborted()
      let inputSha256: string | undefined
      const result = await this.bindings.render(input, { signal,
        beforeFreeze: async () => { await assertPreviewDisplay(input); await this.verifyInput(
          input,
          id,
          caller,
          undefined,
          signal,
        ); await assertPreviewDisplay(input) },
        freeze: async () => {
          await assertPreviewDisplay(input)
          if (inputSha256 !== undefined) fail('EXECUTION_ALREADY_RESERVED')
          id.check(); signal.throwIfAborted()
          await this.store.update(id.ownerKey, id.check, async (current) => {
            const draft = this.draft(current, request.ref, caller)
            if (draft.previewRequestId !== requestId) fail('PREVIEW_STALE')
            if (draft.task) await this.task(current, id, draft.task, caller)
            inputSha256 = this.bindings.requestSha256(input)
            await writeFile(join(outputRoot, 'host-request.json'), canonicalJson(input), { flag: 'wx', mode: 0o600 }); id.check(); signal.throwIfAborted()
          }); id.check(); signal.throwIfAborted()
        },
      }); id.check(); signal.throwIfAborted()
      await assertPreviewDisplay(input)
      if (inputSha256 === undefined) fail('INVALID_RENDER_EXECUTION')
      const artifacts = await this.verifyResult(result, input, inputSha256, id, caller)
      const preview: Preview = { ...(result.editing ? { editing: clone(result.editing), comparison: this.comparison(result, input) } : {}), previewId, requestId, inputSha256, draftId: selected.draft.draftId, draftVersion: selected.draft.version, target: selected.draft.target, settingsSha256: styleSha256(selected.draft.style), sourceSha256: source.sha256, fontPins: fonts, artifacts, measurements: result.measurements, warnings: result.warnings, status: 'RENDERED_LOCAL' }
      return await this.store.update(id.ownerKey, id.check, (state) => {
        const draft = this.draft(state, request.ref, caller)
        if (draft.previewRequestId !== requestId) fail('PREVIEW_STALE')
        draft.preview = preview
        return { action: 'preview', draft: clone(draft), preview }
      })
    } finally { this.bindings.releaseExecution(input) }
  }
  private async checkPreview(draft: Draft, previewId: string, id: Identity, caller?: Caller): Promise<void> {
    const preview = draft.preview
    if (!preview || preview.previewId !== previewId || preview.draftVersion !== draft.version || preview.requestId !== draft.previewRequestId || preview.settingsSha256 !== styleSha256(draft.style)) fail('PREVIEW_STALE')
    const input = JSON.parse(await readFile(join(this.store.memberRoot(id.ownerKey), 'previews', previewId, 'host-request.json'), { encoding: 'utf8', flag: readFlags })) as RendererInput
    if (this.bindings.requestSha256(input) !== preview.inputSha256) fail('PREVIEW_STALE')
    await this.verifyInput(input, id, caller)
  }
  private async artifact(request: Extract<VideoSettingsRequest, { action: 'artifact' }>, id: Identity, caller?: Caller): Promise<Payload> {
    const state = await this.store.read(id.ownerKey, id.check)
    const draft = Object.values(state.drafts).find(draft => draft.preview?.previewId === request.previewId)
    if (!draft) fail('PREVIEW_NOT_FOUND')
    if (caller) this.draft(state, { draftId: draft.draftId, version: draft.version }, caller)
    const artifact = draft.preview?.artifacts.find(item => item.path === request.artifactPath && item.kind === 'preview')
    if (!artifact) fail('PREVIEW_NOT_FOUND')
    const mime = ({ '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4' } as Record<string, 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4'>)[extname(artifact.path)]
    if (!mime) fail('INVALID_SOURCE')
    const root = join(this.store.memberRoot(id.ownerKey), 'previews', request.previewId), path = resolve(root, artifact.path)
    if (!within(root, path)) fail('INVALID_SOURCE')
    const info = await lstat(path)
    if (info.size > (mime === 'video/mp4' ? 32 : 8) * 1024 * 1024) fail('PREVIEW_TOO_LARGE')
    await pinnedFile({ path, sha256: artifact.sha256 }); id.check()
    const bytes = await readFile(path, { flag: readFlags }); id.check(); if (sha(bytes) !== artifact.sha256) fail('SOURCE_CHANGED')
    const current = await this.store.read(id.ownerKey, id.check)
    const currentDraft = this.draft(current, { draftId: draft.draftId, version: draft.version }, caller)
    if (currentDraft.preview?.previewId !== request.previewId || currentDraft.previewRequestId !== draft.previewRequestId) fail('PREVIEW_STALE')
    const frozenInput = JSON.parse(await readFile(join(root, 'host-request.json'), { encoding: 'utf8', flag: readFlags })) as RendererInput
    if (this.bindings.requestSha256(frozenInput) !== currentDraft.preview.inputSha256) fail('PREVIEW_STALE')
    this.verifyParents(currentDraft.preview.artifacts, frozenInput)
    await this.verifyInput(frozenInput, id, caller)
    const finalState = await this.store.read(id.ownerKey, id.check); this.draft(
      finalState,
      { draftId: draft.draftId, version: draft.version },
      caller,
    )
    return { action: 'artifact', mimeType: mime, base64: bytes.toString('base64') }
  }
  private asrKey(id: Identity, task: TaskRef, operationId: string): string {
    return styleSha256([id.ownerKey, task.sessionId, task.taskId, operationId])
  }
  private preparationView(record: AsrPreparationRecord, result?: AsrResult, inactive = false): AsrPreparationView {
    const attempt = record.attempts.find(item => item.attemptId === record.currentAttemptId)
    if (!attempt) fail('ASR_PREPARATION_CORRUPT')
    const original = attempt.result, observed = result ?? original
    const adoptionUnknown = inactive && attempt.hostAdopted && !record.selectionPlan && !record.render && !record.cancelled
    const status = adoptionUnknown ? 'UNKNOWN' : record.cancelled && !attempt.hostAdopted || observed?.emptyResult === true ? 'FAILED' : result?.status ?? attempt.status
    let recovery: AsrPreparationView['recovery'] = { action: 'none', reason: 'ASR_OPERATION_SETTLED', willRunInference: false }
    if (!record.cancelled && !record.render && !attempt.hostAdopted) {
      recovery = { action: 'query', reason: observed?.code ?? 'ASR_RESULT_NOT_COMMITTED', willRunInference: null }
      // Only a fresh Host observation can enable a user-triggered retry.
      if (result?.status === 'FAILED' && result.processSettled === true && result.emptyResult !== true) {
        recovery = { action: 'none', reason: result.recoveryReason ?? result.code ?? 'ASR_RETRY_NOT_ALLOWED', willRunInference: false }
        const runtime = attempt.processing?.runtime ?? record.selection.asrRuntime
        if (result.reprocess && this.bindings.asrRuntime
          && canonicalJson(runtime.runtimeManifest) === canonicalJson(this.bindings.asrRuntime.runtimeManifest)) {
          recovery = runtime.producer.sha256 !== this.bindings.asrRuntime.producer.sha256
            ? { action: 'reprocessRaw', reason: 'ASR_RAW_REPROCESS_AVAILABLE', willRunInference: false }
            : { action: 'none', reason: 'ASR_NORMALIZATION_REVISION_REQUIRED', willRunInference: false }
        } else if (result.code !== undefined && !attempt.processing && this.bindings.asrRuntime
          && (['ASR_CHILD_START_FAILED', 'ASR_EXECUTABLE_MISSING', 'ASR_TIMEOUT', 'ASR_LOG_LIMIT',
            'ASR_PROGRESS_HANDLER_FAILED', 'RENDER_TIMEOUT', 'RENDER_LOG_LIMIT',
            'ASR_WORKER_KILLED', 'ASR_WORKER_FAILED'].includes(result.code)
            || result.code === 'ASR_RESOURCE_CHANGED'
              && runtime.runtimeManifest.path === this.bindings.asrRuntime.runtimeManifest.path
              && runtime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256
              && canonicalJson(runtime.worker) === canonicalJson(this.bindings.asrRuntime.worker)
              && canonicalJson(runtime.producer) === canonicalJson(this.bindings.asrRuntime.producer))) {
          recovery = { action: 'retryInference', reason: result.code, willRunInference: true }
        }
      } else if (result?.emptyResult === true) recovery = { action: 'none', reason: 'ASR_EMPTY_RESULT', willRunInference: false }
    } else if (adoptionUnknown) recovery = { action: 'query', reason: 'ASR_ADOPTION_COMMIT_UNKNOWN', willRunInference: null }
    const ingest = object(record.selection.selected) ? record.selection.selected.ingest : undefined
    const noAudio=ingest&&object(ingest.normalization.parameters)&&ingest.normalization.parameters.audioStreamIndex===null
      &&object(ingest.normalization.receipt)&&object(
      ingest.normalization.receipt.audioEvidence,
    )&&ingest.normalization.receipt.audioEvidence.sourceAbsent===true
    const speechEvidence:AsrPreparationView['speechEvidence']=noAudio?'NO_AUDIO_STREAM'
      :observed?.status==='FAILED'&&observed.processSettled===true&&observed.code==='ASR_INPUT_DIGITAL_SILENCE'?'DIGITAL_SILENCE'
        :observed?.emptyResult===true?'EMPTY_TRANSCRIPTION_UNEXPLAINED'
          :observed?.status==='TRANSCRIBED_NOT_QC'&&observed.emptyResult===false?'TRANSCRIBED':'UNKNOWN'
    return { operationId: record.operationId, task: clone(record.task), attemptId: attempt.attemptId, status, speechEvidence,
      processSettled: observed?.processSettled === true,
      attempts: [...clone(record.recoveryHistory ?? []), ...record.attempts.map((item) => {
        const evidence = item.attemptId === record.currentAttemptId ? observed : item.result
        return { attemptId:item.attemptId,operationId:record.operationId,status:evidence?.status ?? item.status,
          stage:item.stage,errorCode:evidence?.code ?? item.errorCode,processSettled:evidence?.processSettled === true }
      })],
      stage: record.cancelled ? 'STOPPED' : attempt.stage, errorCode: adoptionUnknown ? 'ASR_ADOPTION_COMMIT_UNKNOWN' : record.cancelled ? 'ASR_CANCELLED' : observed?.emptyResult === true ? 'ASR_EMPTY_RESULT' : result?.code ?? attempt.errorCode,
      diagnostic: safeAsrDiagnostic(observed?.diagnostic, observed?.code),
      normalizationRevision: observed?.normalizationRevision === 'WHISPER_SHARED_BOUNDARY_V2' ? observed.normalizationRevision : null,
      semanticQC: 'UNVERIFIED', warnings: clone(attempt.evidence?.warnings ?? observed?.warnings ?? []),
      emptyResult: observed?.emptyResult ?? null, automaticRetry: false, retryable: false, recovery,
      canRetry: recovery.action === 'reprocessRaw' || recovery.action === 'retryInference',
      parentAttemptId: attempt.processing?.parentAttemptId ?? null, processingRevision: attempt.processing?.processingRevision ?? null,
      reusedInference: observed?.reusedInference === true,
      hostAdopted: attempt.hostAdopted, cancelled: record.cancelled,
      render: record.render ? { workId: record.render.workId, version: record.render.version } : null }
  }
  private async asrRecord(input: unknown, id: Identity, caller?: Caller, signal?: AbortSignal): Promise<AsrPreparationRecord | null> {
    if (!this.bindings.asrPreparation) fail('ASR_PREPARATION_UNAVAILABLE')
    const result = await this.bindings.asrPreparation(boundedJson(input), id.captured, caller, signal)
    if (Array.isArray(result)) fail('ASR_PREPARATION_CORRUPT')
    id.check(); return result
  }
  private async checkAsrSelection(
    selection: AsrSelection,
    id: Identity,
    caller: Caller | undefined,
    signal: AbortSignal,
    verifyFiles = false,
    historical = false,
    verifyMedia = true,
    failureOnly = false,
    sealedSelectionRead = false,
  ): Promise<void> {
    id.check(); signal.throwIfAborted()
    const session = this.owned(id, selection.request.task.sessionId)
    if (!failureOnly && session.cwd !== selection.cwd || caller && caller.sessionId !== session.id) fail('TASK_NOT_OWNED')
    const sealedRead = sealedSelectionRead && this.bindings.canReadSealedSelection?.(selection) === true
    if (!failureOnly && !sealedRead && (canonicalJson(Object.entries(selection.runtime)
      .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())
      !== canonicalJson(Object.entries(this.bindings.runtime)
        .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())
      || !this.bindings.asrRuntime || (historical
      ? selection.asrRuntime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256
      : canonicalJson(Object.entries({ ...selection.asrRuntime })
        .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())
          !== canonicalJson(Object.entries({ ...this.bindings.asrRuntime })
            .map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())))) fail('ASR_RUNTIME_CHANGED')
    if (!failureOnly && historical && verifyMedia && canonicalJson((await this.bindings.capabilities()).rendererIdentity) !== canonicalJson(selection.rendererIdentity)) fail('RENDERER_CHANGED')
    id.check(); signal.throwIfAborted()
    const current = await this.store.readAuthority(id.ownerKey, id.check)
    for (const ref of selection.request.draftRefs ?? []) this.draft(current, ref, caller, id)
    if (selection.sourceBinding && 'sourceId' in selection.sourceBinding) {
      const source = await this.authorizedSource(current, selection.sourceBinding.sourceId, id, caller, session.id, verifyMedia)
      const original = selection.selected.composition?.source ?? selection.selected.ingest?.originalSource ?? selection.selected.source
      if (source.path !== original.path || source.sha256 !== original.sha256) fail('SOURCE_CHANGED')
    } else if (selection.sourceBinding && 'sessionId' in selection.sourceBinding) {
      if (selection.sourceBinding.sessionId !== session.id) fail('SOURCE_NOT_AUTHORIZED')
    } else fail('SOURCE_NOT_AUTHORIZED')
    if (verifyMedia) await pinnedFile(
      failureOnly
        ? selection.selected.composition?.source ?? selection.selected.ingest?.originalSource ?? selection.selected.source
        : selection.selected.source,
      true,
    ); id.check(); signal.throwIfAborted()
    if (!failureOnly && verifyMedia && selection.selected.ingest && (verifyFiles || historical)) {
      const task = { ...selection.request.task }, cwd = session.cwd
      // Keep fresh grants/drafts/source checks at each pass boundary. Per-byte
      // ticks check live identity/cancellation and this task without parsing the store.
      const assertTick = async (): Promise<void> => {
        id.check(); signal.throwIfAborted()
        const currentSession = this.owned(id, task.sessionId, false)
        if (currentSession.cwd !== cwd || selection.cwd !== cwd
          || selection.request.task.sessionId !== task.sessionId || selection.request.task.taskId !== task.taskId
          || caller && caller.sessionId !== currentSession.id) fail('TASK_NOT_OWNED')
        return Promise.resolve()
      }
      await this.bindings.verifyIngest(selection.selected.ingest, { signal, assertTick,
        historicalProducer: { rendererIdentity: selection.rendererIdentity, runtime: selection.runtime },
        assertCurrent: () => this.checkAsrSelection(selection, id, caller, signal, false, historical, false, false, sealedSelectionRead) })
    }
    const music = selection.selected.editing?.audio.music.mode === 'selected' ? selection.selected.editing.audio.music.resource : undefined
    if (verifyFiles && !failureOnly && music) await pinnedFile(music, true)
    id.check(); signal.throwIfAborted()
  }
  private async asrMigrationRequired(record: AsrPreparationRecord, id: Identity): Promise<boolean> {
    if(!this.bindings.asrRuntime)fail('INSTALLED_ASR_DEPENDENCY_UNBOUND')
    return record.cwd !== this.owned(id, record.task.sessionId).cwd
      || !record.selection.selected.ingest && record.selection.selected.source.kind === 'video'
      || canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [
        role, pin?.sha256 ?? null]).sort())
        !== canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [
          role, pin?.sha256 ?? null]).sort())
      || record.selection.asrRuntime.worker.sha256 !== this.bindings.asrRuntime.worker.sha256
      || record.selection.asrRuntime.runtimeManifest.sha256 !== this.bindings.asrRuntime.runtimeManifest.sha256
      || canonicalJson(record.selection.rendererIdentity) !== canonicalJson((await this.bindings.capabilities()).rendererIdentity)
  }
  private writerQuiescent(record: AsrPreparationRecord, id: Identity, renderController?: AbortController): boolean {
    const attempt = record.attempts.find(item => item.attemptId === record.currentAttemptId), writer = attempt?.writer
    if (!writer || !Number.isSafeInteger(writer.pid) || writer.pid < 1) return false
    const active = this.asrOperations.get(this.asrKey(id, record.task, record.operationId))
    // Only the controller held by this render may exclude its own registration.
    // Reads and other renders still see it as an active writer.
    if (active ? active.controller !== renderController : renderController !== undefined) return false
    if (renderController?.signal.aborted) return false
    // A verified terminal worker result, failed or transcribed, belongs to this operation, even if its
    // old Host PID has since been reused. Never signal that unrelated process.
    if((attempt.status==='FAILED'||attempt.status==='TRANSCRIBED_NOT_QC')&&attempt.result?.status===attempt.status&&attempt.result.processSettled===true&&attempt.result.binding&&
      canonicalJson(attempt.result.binding)===canonicalJson(
        { ownerKey:record.ownerKey,sessionId:record.task.sessionId,taskId:record.task.taskId,operationId:record.operationId },
      ))return true
    if (writer.pid === process.pid) return writer.instanceId === this.bootId
    try { process.kill(writer.pid, 0); return false }
    // Native process errors may originate in the Host realm, outside this module's Error constructor.
    catch (error) { return (error as NodeJS.ErrnoException | null)?.code === 'ESRCH' }
  }
  private async observePreparation(
    record: AsrPreparationRecord,
    id: Identity,
    caller: Caller | undefined,
    signal: AbortSignal,
  ): Promise<AsrResult> {
    const attempt = record.attempts.find(item => item.attemptId === record.currentAttemptId)
    if (!attempt) fail('ASR_PREPARATION_CORRUPT')
    if (!this.writerQuiescent(record, id)) return { status: 'UNKNOWN', code: 'ASR_WRITER_EXIT_UNCONFIRMED' }
    if (record.cancelled || record.render || attempt.hostAdopted) return { status: 'UNKNOWN', code: 'ASR_OPERATION_SETTLED' }
    if (!(attempt.parameters || attempt.analysisRun) || !this.bindings.recoverAsr) return { status: 'UNKNOWN', code: 'ASR_RESULT_NOT_COMMITTED' }
    const failureOnly = await this.asrMigrationRequired(record, id)
    if (failureOnly && attempt.processing) return { status:'UNKNOWN', code:'ASR_REPROCESS_MIGRATION_UNSUPPORTED' }
    const assertCurrent = () => this.checkAsrSelection(record.selection, id, caller, signal, false, true, false, failureOnly)
    await this.checkAsrSelection(record.selection, id, caller, signal, true, true, true, failureOnly)
    let result: AsrResult
    try { result = await this.bindings.recoverAsr(
      record,
      { captured: id.captured, caller, signal, assertCurrent, failureOnly },
    ); await this.checkAsrSelection(record.selection, id, caller, signal, true, true, true, failureOnly) }
    catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error
      return { status: 'UNKNOWN', code: 'ASR_RESULT_NOT_COMMITTED' }
    }
    if (!this.writerQuiescent(record, id) || result.processSettled !== true) return { status: 'UNKNOWN', code: 'ASR_WRITER_EXIT_UNCONFIRMED' }
    if (result.status !== 'UNKNOWN') {
      const expected = {
        ownerKey: record.ownerKey,
        sessionId: record.task.sessionId,
        taskId: record.task.taskId,
        operationId: record.operationId,
      }
      if (!result.binding || canonicalJson(result.binding) !== canonicalJson(expected) || !result.request) fail('ASR_RESULT_BINDING_MISMATCH')
      const previous = attempt.result?.request
      if (previous && canonicalJson(previous) !== canonicalJson(result.request)) fail('ASR_RESULT_BINDING_MISMATCH')
      if (attempt.result?.analysisFailure && canonicalJson(attempt.result.analysisFailure) !== canonicalJson(result.analysisFailure)) fail('ASR_RESULT_BINDING_MISMATCH')
      const analysisRequest = object(attempt.analysisRun) && object(attempt.analysisRun.request) ? attempt.analysisRun.request : null
      const expectedPath = attempt.parameters
        ? join(record.cwd, 'media-output', 'asr-preparations', sha(JSON.stringify(expected)).slice(0, 32), attempt.attemptId, 'request.json')
        : analysisRequest?.path
      if (result.request.path !== expectedPath || !attempt.parameters && result.request.sha256 !== analysisRequest?.sha256) fail('ASR_RESULT_BINDING_MISMATCH')
      if (result.reprocess) {
        const parent = result.reprocess, runtime = attempt.processing?.runtime ?? record.selection.asrRuntime
        if (attempt.processing || result.status !== 'FAILED' || parent.attemptId !== attempt.attemptId
          || canonicalJson(parent.request) !== canonicalJson(result.request)
          || ['runtimeManifest', 'worker', 'producer'].some(key => canonicalJson(parent[key as keyof AsrRuntime]) !== canonicalJson(runtime[key as keyof AsrRuntime]))
          || parent.process.path !== join(dirname(expectedPath), 'process.json')
          || parent.failure.path !== join(dirname(expectedPath), 'asr-failure.json')
          || parent.rawResult.path !== join(dirname(expectedPath), 'raw-asr.json')) fail('ASR_RESULT_BINDING_MISMATCH')
      }
      await pinnedFile(result.request); await assertCurrent()
      if (result.status === 'TRANSCRIBED_NOT_QC') {
        // B10/B32: a quiescent, fully bound but not-yet-adopted result is adopted, never re-recognized.
        if (result.semanticQC !== 'UNVERIFIED' || typeof result.emptyResult !== 'boolean' || !Array.isArray(result.warnings)
          || !Array.isArray(result.content?.transcriptRefs) || !result.content.transcriptRefs.length || !object(result.content.wav)) fail('ASR_RESULT_BINDING_MISMATCH')
        for (const file of [...result.content.transcriptRefs, result.content.wav]) {
          if (!within(record.cwd, file.path)) fail('ASR_RESULT_BINDING_MISMATCH')
          await this.pinnedContentFile(file)
        }
        // A verified empty transcript remains failed speech evidence, available for visual inspection only.
        if (result.emptyResult) return result
        const review: AsrReviewEvidence = { operationId: record.operationId, attemptId: attempt.attemptId,
          status: 'TRANSCRIBED_NOT_QC', semanticQC: 'UNVERIFIED', warnings: clone(result.warnings), emptyResult: false }
        await this.asrRecord({ action: 'adopt', task: record.task, operationId: record.operationId,
          attemptId: attempt.attemptId, evidence: review }, id, caller, signal)
        await assertCurrent()
      }
    }
    return result
  }
  private async selectionEvidence(
    record: AsrPreparationRecord, id: Identity, caller: Caller | undefined, signal: AbortSignal, offset = 0, sealedSelectionRead = false,
  ) {
    const attempt=record.attempts.at(-1),selected=record.selection.selected,goal=record.selection.request.selectionGoal
    if(!safeText(goal,4096)||record.cancelled||!attempt||attempt.attemptId!==record.currentAttemptId
      ||attempt.result?.status!=='TRANSCRIBED_NOT_QC'||attempt.result.emptyResult!==false||attempt.result.processSettled!==true
      ||!selected.ingest||!selected.editing||!this.bindings.recoverAsr)fail('SELECTION_PREPARATION_UNAVAILABLE')
    if(!Number.isSafeInteger(offset)||offset<0||offset>20000)fail('INVALID_REQUEST')
    const checkSelection = (verifyFiles: boolean) =>
      this.checkAsrSelection(record.selection, id, caller, signal, verifyFiles, false, verifyFiles, false, sealedSelectionRead)
    const check=()=>checkSelection(false)
    await checkSelection(true)
    const result=await this.bindings.recoverAsr(record,{ captured:id.captured,caller,signal,assertCurrent:check,sealedSelectionRead })
    if(result.status!=='TRANSCRIBED_NOT_QC'||result.processSettled!==true||result.emptyResult!==false
      || !result.content || canonicalJson(result.content) !== canonicalJson(attempt.result.content)
      || canonicalJson(result.request) !== canonicalJson(attempt.result.request))
      fail('SELECTION_PREPARATION_CHANGED','selection.evidence.recoveredResult')
    const content=result.content
    for(const pin of [...content.transcriptRefs,content.wav]){await this.pinnedContentFile(pin);await check()}
    const { words }=await this.readTranscriptWords(content.transcriptRefs,content.wav,path=>readFile(path,{ flag:readFlags }),check)
    if(offset>words.length)fail('INVALID_REQUEST')
    const clock=selected.ingest.clock
    const context:SemanticSelectionContext={ operationId:record.operationId,task:clone(record.task),attemptId:attempt.attemptId,
      goal:goal,transcriptSha256:styleSha256(content),sourceSha256:selected.source.sha256,wavSha256:content.wav.sha256,
      durationSeconds:clock.durationSeconds,
      fps:clock.frameRate.numerator/clock.frameRate.denominator,speed:selected.editing.speed??1,
      targetDuration:boundedJson(selected.editing.targetDuration),words:[],offset,
      nextOffset:words.length,totalWords:words.length,
      request:boundedJson(record.selection.request),semanticQC:'UNVERIFIED' }
    // Include every serialized word field and request overhead, leaving space for
    // the tool envelope below the normal SDK spill-policy budget. Never split a word.
    let next=offset,characters=0,serialized=JSON.stringify(context).length
    for (const word of words.slice(offset,offset+1000)) {
      const size=JSON.stringify(word).length+(next>offset?1:0)
      if(characters+word.text.length>24000||serialized+size>32000)break
      serialized+=size;characters+=word.text.length;next++
    }
    if(serialized>32000||next===offset&&next<words.length)fail('SELECTION_CONTEXT_TOO_LARGE')
    context.words=words.slice(offset,next);context.nextOffset=next<words.length?next:null
    await checkSelection(true)
    return { context,words,result }
  }
  private async preparedSelectionContext(
    record:AsrPreparationRecord,
    id:Identity,
    caller:Caller|undefined,
    signal:AbortSignal,
    offset=0,
    renderController?:AbortController,
  ):Promise<SemanticSelectionContext|VisualSelectionContext> {
    const attempt=record.attempts.at(-1),selected=record.selection.selected,goal=record.selection.request.selectionGoal
    if(attempt?.result?.status==='TRANSCRIBED_NOT_QC'&&attempt.result.emptyResult===false)
      return (await this.selectionEvidence(record,id,caller,signal,offset)).context
    if(offset!==0)fail('INVALID_REQUEST')
    const ingest=selected.ingest,clock=ingest?.clock
    if(!safeText(goal,4096)||!attempt||attempt.attemptId!==record.currentAttemptId||record.cancelled||record.render||
      !ingest||!clock||!selected.editing||selected.source.kind!=='video'||
      selected.source.path!==ingest.workingSource.path||selected.source.sha256!==ingest.workingSource.sha256||
      !this.writerQuiescent(record,id,renderController))fail('SELECTION_PREPARATION_UNAVAILABLE')
    // A visual read verifies the same original media and quiescent attempt; it
    // does not depend on the ASR worker version or change the failed ASR result.
    const originalPin=styleSha256(record)
    const check=async()=>{
      id.check();signal.throwIfAborted()
      const session=this.owned(id,record.task.sessionId)
      if(record.ownerKey!==id.ownerKey||record.cwd!==session.cwd||record.selection.cwd!==session.cwd||
        record.selection.request.operationId!==record.operationId||
        canonicalJson(record.selection.request.task)!==canonicalJson(record.task)||
        styleSha256(record.selection)!==record.intentDigest||
        canonicalJson(
          Object.entries(record.selection.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role,
            pin?.sha256 ?? null]).sort(),
        )!==canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [
          role, pin?.sha256 ?? null]).sort())||
        !this.writerQuiescent(record,id,renderController))fail('SELECTION_PREPARATION_CHANGED','selection.visual.binding')
      await this.checkAsrSelection(record.selection,id,caller,signal,false,false,false,true)
      const current=await this.asrRecord({ action:'read',task:record.task,operationId:record.operationId },id,caller,signal)
      if(!current||styleSha256(current)!==originalPin)fail('SELECTION_PREPARATION_CHANGED','selection.visual.recordChanged')
      id.check();signal.throwIfAborted()
    }
    await check()
    // Read-only evidence survives a validator update. Verify the current runtime
    // and the original ingest producer below; do not rewrite the saved selection.
    await this.bindings.capabilities({ signal });await check()
    // Match ordinary ingest verification: full record checks at pass boundaries,
    // live identity/cancellation and the binding's task snapshot on every chunk.
    const tick=async():Promise<void>=>{
      id.check();signal.throwIfAborted()
      const session=this.owned(id,record.task.sessionId,false)
      if(record.cwd!==session.cwd||record.selection.cwd!==session.cwd
        ||caller&&caller.sessionId!==session.id||!this.writerQuiescent(record,id,renderController))fail('SELECTION_PREPARATION_CHANGED','selection.visual.tick')
      return Promise.resolve()
    }
    await this.bindings.verifyIngest(ingest,{ signal,assertCurrent:check,assertTick:tick,
      historicalProducer:{ rendererIdentity:record.selection.rendererIdentity,runtime:record.selection.runtime } });await check()
    if(selected.composition){await this.bindings.verifyComposition(
      selected.composition,
      { signal,assertCurrent:check,assertTick:tick },
    );await check()}
    await pinnedFile(selected.source,true);await check()
    const context:VisualSelectionContext={ basis:'VISUAL_FRAMES',coordinateSystem:'WORKING_SOURCE_SECONDS',
      operationId:record.operationId,task:clone(record.task),attemptId:attempt.attemptId,goal:goal,
      sourceSha256:selected.source.sha256,clockId:clock.id,durationSeconds:clock.durationSeconds,
      fps:clock.frameRate.numerator/clock.frameRate.denominator,speed:selected.editing.speed??1,
      targetDuration:boundedJson(selected.editing.targetDuration),request:boundedJson(record.selection.request),
      speechEvidence:this.preparationView(record).speechEvidence,semanticQC:'UNVERIFIED',
      ...(attempt.frameEvidence?{ coverRequirements:clone(attempt.frameEvidence.coverRequirements) }:{}) }
    if(!Number.isFinite(context.fps)||context.fps<=0||!Number.isFinite(context.durationSeconds)||context.durationSeconds<=0||
      !Number.isFinite(context.speed)||context.speed<=0)fail('SELECTION_PREPARATION_CHANGED','selection.visual.clock')
    await check();return context
  }
  private async checkedSelectionSources(request: Extract<VideoSettingsRequest, { action:'render' }>, id: Identity, caller: Caller | undefined, signal: AbortSignal) {
    try {
      const parts=request.selectionSources, plan=request.sourcePlan
      if(!Array.isArray(parts)||!parts.length||parts.length>128||plan?.mode!=='concat'||request.clip||request.sourceTracks)
        fail('SELECTION_PLAN_INVALID')
      const clips:MediaComposition['input']['clips']=[], identities=new Map<string,string>()
      for(const part of parts){
        exact(part,['operationId','attemptId','transcriptSha256','ranges','dialogue'])
        if(!safeText(part.operationId,128)||part.operationId===request.operationId||!Array.isArray(part.ranges)||!part.ranges.length)
          fail('SELECTION_PLAN_INVALID')
        const record=await this.asrRecord({ action:'read',task:request.task,operationId:part.operationId },id,caller,signal)
        if(!record||record.cancelled||record.render||record.currentAttemptId!==part.attemptId||!object(record.selection) || !object(
          record.selection.selected) || !record.selection.selected.ingest||!this.writerQuiescent(record,id))
          fail('SELECTION_PREPARATION_CHANGED','selection.sources.part')
        const { context,words }=await this.selectionEvidence(record,id,caller,signal)
        if(part.transcriptSha256!==context.transcriptSha256)fail('SELECTION_TRANSCRIPT_CHANGED')
        if(record.selection.request.dialogueReview&&!part.dialogue)fail('DIALOGUE_REVIEW_REQUIRED')
        if(part.dialogue)compileDialoguePlan(part.dialogue,context,words,part.ranges)
        const ingest=record.selection.selected.ingest, fps=ingest.clock.frameRate.numerator/ingest.clock.frameRate.denominator
        let end=0
        for(const range of part.ranges){
          exact(range,['startSeconds','endSeconds'])
          if(!Number.isFinite(range.startSeconds)||!Number.isFinite(range.endSeconds)||range.startSeconds<end
          ||range.endSeconds<=range.startSeconds||range.endSeconds>ingest.clock.durationSeconds+1e-8)fail('SELECTION_PLAN_INVALID')
          // The compositor keeps complete CFR frames. Validate those exact inward
          // edges against the original words, not only the requested decimals.
          const a=Math.ceil(range.startSeconds*fps-1e-8)/fps,b=Math.floor(range.endSeconds*fps+1e-8)/fps
          if(b<=a||!words.some(word=>word.startSeconds>=a-1e-8&&word.endSeconds<=b+1e-8))fail('SELECTION_PLAN_EMPTY_SPEECH')
          if(words.some(word=>(a>word.startSeconds+1e-8&&a<word.endSeconds-1e-8)||(b>word.startSeconds+1e-8&&b<word.endSeconds-1e-8)))
            fail('SELECTION_CROSSES_WORD')
          clips.push({ source:clone(ingest.originalSource),ingest:clone(ingest),...range })
          if(clips.length>128)fail('SELECTION_PLAN_INVALID')
          end=range.endSeconds
        }
        identities.set(part.operationId,styleSha256(record))
      }
      const expected=clips.map(
        ({ source,startSeconds,endSeconds })=>({ source:{ path:source.path,sha256:source.sha256 },startSeconds,endSeconds }),
      )
      if(canonicalJson(expected)!==canonicalJson(plan.clips))fail('SELECTION_SOURCE_MISMATCH')
      const assertCurrent=async()=>{
        id.check();signal.throwIfAborted()
        for(const [operationId,digest] of identities){
          const record=await this.asrRecord({ action:'read',task:request.task,operationId },id,caller,signal)
          if(!record||record.cancelled||record.render||!this.writerQuiescent(record,id)||styleSha256(record)!==digest)fail('SELECTION_PREPARATION_CHANGED','selection.sources.record')
        }
        id.check();signal.throwIfAborted()
      }
      await assertCurrent()
      return { clips,assertCurrent }
    } catch (error) {
      this.rejectSelectionInput(error)
    }
  }
  private rejectSelectionInput(error: unknown): never {
    const refined = reasonedPlanError(error)
    if (this.selectionInputRejections instanceof WeakSet) {
      if (error instanceof Rejected || isPlanRejection(error)) this.selectionInputRejections.add(error)
      if (refined !== error && isPlanRejection(refined)) this.selectionInputRejections.add(refined)
    }
    throw refined
  }
  private async completeSelection(
    request:RenderRequest,
    record:AsrPreparationRecord,
    id:Identity,
    caller:Caller|undefined,
    signal:AbortSignal,
    renderController?:AbortController,
  ) {
    const plan=request.selectionPlan
    if (!plan) fail('SELECTION_PREPARATION_UNAVAILABLE')
    let review: AsrReviewEvidence | undefined
    try {
      checkSelectionPlan(
        plan,
        { attemptId:record.currentAttemptId,durationSeconds:record.selection.selected.ingest?.clock.durationSeconds },
      )
      const { ownerEpoch:_owner,selectionPlan:_plan,...original }=request
      if(canonicalJson(original)!==canonicalJson(record.selection.request))fail('SELECTION_PREPARATION_CHANGED','selection.sources.request')
      const { editing } = record.selection.selected
      if(!record.selection.selected.ingest || !editing)fail('SELECTION_PREPARATION_UNAVAILABLE')
      if('basis' in plan){
        if(request.targets.some(target=>target.kind==='subtitle')||request.dialogueReview
          ||record.selection.selected.content.subtitleCues?.length)
          throw planRejectionError('SELECTION_VISUAL_SPEECH_REQUIRED','selectionPlan.basis','原任务仍有字幕或对白义务，不能用纯画面计划替代')
        const context=await this.preparedSelectionContext(record,id,caller,signal,0,renderController)
        if(!('basis' in context))fail('SELECTION_PREPARATION_CHANGED','selection.sources.basis')
        const projection=visualFullSourceProjection(record.selection.request,record.selection.selected,plan)
        const clock=record.selection.selected.ingest.clock,clip=projection?.clip??record.selection.request.clip,fps=context.fps
        const ranges=editingSelectionFrames({ mode:'keep',ranges:projection?.ranges??plan.ranges },fps,
          clip?Math.ceil(clip.startSeconds*fps-1e-8):0,clip?Math.floor(clip.endSeconds*fps+1e-8):clock.frameCount)
        const duration=ranges.reduce((sum,[a,b])=>sum+b-a,0)/fps/context.speed,target=editing.targetDuration
        if(target.mode==='range'&&(duration<target.minSeconds-1e-8||duration>target.maxSeconds+1e-8))fail('SELECTION_DURATION_MISMATCH')
      }else{
        const sealedRead = !record.attempts.at(-1)?.processing && this.writerQuiescent(record,id,renderController)
          && this.bindings.canReadSealedSelection?.(record.selection) === true
        const evidence=await this.selectionEvidence(record,id,caller,signal,0,sealedRead)
        const { context,words,result }=evidence
        if (!Array.isArray(result.warnings)) fail('ASR_RESULT_BINDING_MISMATCH')
        review={ operationId:record.operationId,attemptId:record.currentAttemptId,status:'TRANSCRIBED_NOT_QC',
          semanticQC:'UNVERIFIED',warnings:clone(result.warnings),emptyResult:false }
        if(plan.transcriptSha256!==context.transcriptSha256)throw planRejectionError('SELECTION_TRANSCRIPT_CHANGED','selectionPlan.transcriptSha256',`transcriptSha256 须为当前转写「${context.transcriptSha256}」`)
        if(record.selection.selected.content.subtitleCues?.length){
          const clock=record.selection.selected.ingest.clock
          if((record.selection.selected.editing?.speed??1)!==1||plan.dialogue||plan.ranges.length!==1||plan.ranges[0]?.startSeconds!==0
          ||Math.abs(plan.ranges[0].endSeconds-clock.durationSeconds)>1e-8
          ||record.selection.request.clip&& (record.selection.request.clip.startSeconds!==0
            ||Math.abs(record.selection.request.clip.endSeconds-clock.durationSeconds)>1/context.fps))
            fail('AUTHORED_SELECTION_MUST_PRESERVE_SOURCE')
        }
        if(request.dialogueReview && !plan.dialogue)fail('DIALOGUE_REVIEW_REQUIRED')
        // Authored full-source plans use the working clock. Container duration can
        // end between frames; applying it again would discard the final frame.
        const clip=record.selection.selected.content.subtitleCues?.length?undefined:record.selection.request.clip,
          clock=record.selection.selected.ingest.clock,fps=context.fps
        const ranges=editingSelectionFrames({ mode:'keep-words',ranges:plan.ranges },fps,clip?Math.ceil(clip.startSeconds*fps-1e-8):0,clip?Math.floor(clip.endSeconds*fps+1e-8):clock.frameCount)
        const conflictWordIndex = words.findIndex(w => plan.ranges.some(r => [r.startSeconds, r.endSeconds].some(
          time => w.startSeconds < time && time < w.endSeconds)))
        const word = words[conflictWordIndex]
        if (word !== undefined) {
          const requestedRanges = plan.ranges.filter(r => r.startSeconds <= word.endSeconds && r.endSeconds >= word.startSeconds)
          const alignedRanges = ranges.map(([a, b]): [number, number] => [a / fps, b / fps]).filter(([a,
            b]) => a <= word.endSeconds && b >= word.startSeconds)
          throw Object.assign(new Rejected('SELECTION_CROSSES_WORD'), { details: {
            stage: 'editing', conflictWordIndex, wordStart: word.startSeconds, wordEnd: word.endSeconds,
            coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS', sourceSha256: context.sourceSha256, wavSha256: context.wavSha256,
            frameRate: String(clock.frameRate.numerator) + '/' + String(clock.frameRate.denominator),
            requestedRanges: requestedRanges.slice(0, 4), alignedRanges: alignedRanges.slice(0, 4),
            rangesTruncated: requestedRanges.length > 4 || alignedRanges.length > 4, automaticSnap: 'NOT_APPLIED',
          } })
        }
        if(!words.some(w=>plan.ranges.some(r=>w.startSeconds>=r.startSeconds&&w.endSeconds<=r.endSeconds)))fail('SELECTION_HAS_NO_SPEECH')
        if(plan.dialogue)compileDialoguePlan(plan.dialogue,context,words,plan.ranges)
        const duration=ranges.reduce((sum,[a,b])=>sum+b-a,0)/fps/context.speed,target=editing.targetDuration
        if(target.mode==='range'&&(duration<target.minSeconds-1e-8||duration>target.maxSeconds+1e-8))fail('SELECTION_DURATION_MISMATCH')
      }
      const material=materializeSelectionCover(record,plan)
      validateCoverIntent(material.content,material.source,material.styles,request.targets)
    } catch (error) {
      this.rejectSelectionInput(error)
    }
    // Plan writes and adoption are outside the pre-media wrapper: their failures must not become NOT_STARTED.
    const planned=await this.asrRecord({ action:'plan',task:record.task,operationId:record.operationId,attemptId:record.currentAttemptId,plan },id,caller,signal)
    if('basis' in plan){
      if(!planned||planned.currentAttemptId!==record.currentAttemptId||canonicalJson(planned.selectionPlan)!==canonicalJson(plan))fail('SELECTION_PLAN_COMMIT_UNKNOWN')
      return planned
    }
    if (!review) fail('ASR_RESULT_BINDING_MISMATCH')
    const adopted=await this.asrRecord({ action:'adopt',task:record.task,operationId:record.operationId,attemptId:record.currentAttemptId,evidence:review },id,caller,signal)
    if(!adopted?.attempts.at(-1)?.hostAdopted)fail('ASR_ADOPTION_COMMIT_UNKNOWN')
    return adopted
  }
  private async preparationAction(request: Extract<VideoSettingsRequest, { action: 'readPreparation' | 'prepareSelectionFrames' | 'retryPreparation' | 'cancelPreparation' }>,
    id: Identity, caller: Caller | undefined, signal: AbortSignal): Promise<Payload> {
    checkTask(request.task)
    if (!safeText(request.operationId) || request.action !== 'readPreparation' && !safeText(request.expectedAttemptId)) fail('INVALID_REQUEST')
    const record = await this.asrRecord({ action: 'read', task: request.task, operationId: request.operationId }, id, caller, signal)
    if (!record) {
      if (request.action !== 'readPreparation') fail('ASR_PREPARATION_NOT_FOUND')
      return { action: request.action, preparation: null }
    }
    const requestedOperationId=request.operationId
    const view=(result?:AsrResult,inactive=false):AsrPreparationView=>({
      ...this.preparationView(record,result,inactive),
      requestedOperationId,
    })
    request = { ...request, operationId:record.operationId }
    const key = this.asrKey(id, request.task, request.operationId), active = this.asrOperations.get(key)
    if (request.action === 'cancelPreparation') {
      if (request.expectedAttemptId !== record.currentAttemptId) fail('ASR_ATTEMPT_CHANGED')
      const stop = async (): Promise<void> => {
        active?.controller.abort()
        try { await this.bindings.cancelAsr?.(
          { task: request.task, operationId: request.operationId, attemptId: request.expectedAttemptId },
          id.captured,
        ) }
        finally { if (active) await active.operation.catch(() => { /* Original operation retains its own failure evidence. */ }) }
      }
      let cancelled: AsrPreparationRecord | null
      try { cancelled = await this.asrRecord({ action: 'cancel', task: request.task, operationId: request.operationId, attemptId: request.expectedAttemptId }, id, caller, signal) }
      catch (_unconfirmed) {
        await stop().catch(() => { /* The original operation's AbortSignal already prevents continuation. */ })
        fail('ASR_CANCELLATION_COMMIT_UNKNOWN')
      }
      await stop()
      return { action: request.action, preparation: cancelled ? this.preparationView(cancelled) : null }
    }
    if(request.action==='prepareSelectionFrames'){
      if(active||request.expectedAttemptId!==record.currentAttemptId||record.cancelled||record.render
        ||!Array.isArray(request.timestamps)||request.timestamps.length<1||request.timestamps.length>6
        ||new Set(request.timestamps).size!==request.timestamps.length
        ||request.timestamps.some((time,index)=>!Number.isFinite(time)||time<0||index>0&&time<=(request.timestamps[index-1] ?? time))||!this.bindings.prepareSelectionFrames)fail('SELECTION_PREPARATION_UNAVAILABLE')
      const context=await this.preparedSelectionContext(record,id,caller,signal)
      // Advance only the exact receipt from our frame write. Every other read
      // compares the complete record, including prior attempts and evidence.
      let expected=clone(record)
      const check=async(candidate=expected)=>{
        id.check();signal.throwIfAborted()
        if(this.owned(id,record.task.sessionId).cwd!==record.cwd)fail('SELECTION_PREPARATION_CHANGED','selection.frames.cwd')
        if(canonicalJson(Object.entries(record.selection.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort())!==canonicalJson(Object.entries(this.bindings.runtime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort()))fail('SELECTION_PREPARATION_CHANGED','selection.frames.runtime')
        await this.checkAsrSelection(record.selection,id,caller,signal,false,false,false,true)
        const current=await this.asrRecord({ action:'read',task:record.task,operationId:record.operationId },id,caller,signal)
        if(!current)fail('SELECTION_PREPARATION_CHANGED','selection.frames.recordMissing')
        if(styleSha256(current)!==styleSha256(candidate))fail('SELECTION_PREPARATION_CHANGED','selection.frames.recordChanged')
        if(!this.writerQuiescent(current,id))fail('SELECTION_PREPARATION_CHANGED','selection.frames.writer')
        id.check();signal.throwIfAborted()
      }
      const assertFrameCommit=async(committed:AsrPreparationRecord)=>{
        if(!committed.attempts.at(-1)?.frameEvidence)fail('SELECTION_FRAME_COMMIT_UNKNOWN')
        const before=clone(expected),after=clone(committed)
        // The durable service adds bookkeeping timestamps outside the public
        // preparation view. Only this own-write comparison omits them.
        for(const value of [before,after]){
          Reflect.deleteProperty(value,'updatedAt')
          const attempt=value.attempts.at(-1)
          if (!attempt) fail('SELECTION_PREPARATION_CHANGED','selection.frames.ownWrite')
          Reflect.deleteProperty(attempt,'updatedAt');delete attempt.frameEvidence
        }
        if(styleSha256(before)!==styleSha256(after))fail('SELECTION_PREPARATION_CHANGED','selection.frames.ownWrite')
        await check(committed)
        expected=clone(committed)
      }
      await check()
      const evidence=await this.bindings.prepareSelectionFrames({ task:record.task,operationId:record.operationId,
        attemptId:record.currentAttemptId,selection:clone(record.selection),timestamps:request.timestamps },
      { captured:id.captured,caller,signal,assertCurrent:()=>check(),assertFrameCommit })
      await check()
      const updated=await this.asrRecord({ action:'read',task:record.task,operationId:record.operationId },id,caller,signal)
      await check()
      if(!updated?.attempts.at(-1)?.frameEvidence||canonicalJson(updated.attempts.at(-1)?.frameEvidence)!==canonicalJson(evidence)
        ||evidence.clockId!==record.selection.selected.ingest?.clock.id
        ||request.timestamps.some(time=>!evidence.frames.some(frame=>frame.requestedSeconds===time)))
        fail('SELECTION_FRAME_COMMIT_UNKNOWN')
      const common={ task:clone(record.task),operationId:record.operationId,attemptId:record.currentAttemptId,
        ingest:clone(record.selection.selected.ingest),coordinateSystem:'WORKING_SOURCE_SECONDS' as const,
        frames:clone(evidence.frames.filter(frame=>request.timestamps.includes(frame.requestedSeconds))) }
      if('basis' in context){
        if(context.speechEvidence==='TRANSCRIBED')fail('SELECTION_PREPARATION_CHANGED','selection.frames.speechEvidence')
        return { action:'selectionFramesPrepared',selectionFrames:{ ...common,speechEvidence:context.speechEvidence } }
      }
      return { action:'selectionFramesPrepared',selectionFrames:{ ...common,speechEvidence:'TRANSCRIBED' as const,
        wavSha256:context.wavSha256,transcriptSha256:context.transcriptSha256 } }
    }
    if (request.action === 'retryPreparation') {
      if (active || request.expectedAttemptId !== record.currentAttemptId || record.cancelled || record.render) fail('ASR_RETRY_NOT_ALLOWED')
      const result = await this.observePreparation(record, id, caller, signal)
      const attempt = record.attempts.find(item => item.attemptId === record.currentAttemptId)
      if (!attempt?.writer || !this.preparationView(record, result).canRetry) fail('ASR_RETRY_NOT_ALLOWED')
      const observation: AsrFailureObservation = { result, writer: clone(attempt.writer), writerQuiescent: true }
      const currentAsr = this.bindings.asrRuntime
      if (!currentAsr) fail('INSTALLED_ASR_DEPENDENCY_UNBOUND')
      const migration = !result.reprocess && canonicalJson(
        Object.entries(record.selection.asrRuntime).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role,
          pin?.sha256 ?? null]).sort(),
      )
        !== canonicalJson(
          Object.entries(currentAsr).map(([role, pin]: [string, Partial<SourceFile> | undefined]) => [role, pin?.sha256 ?? null]).sort(),
        ) || await this.asrMigrationRequired(record,id)
      const operationId = migration ? 'asr-migrate-'+styleSha256([record.operationId,record.currentAttemptId,this.bindings.runtime,this.bindings.asrRuntime,this.owned(id,record.task.sessionId).cwd]).slice(0,40) : record.operationId
      const original = { ...clone(record.selection.request), operationId, ownerEpoch: id.ownerEpoch }
      if (migration && original.asrLanguage === undefined && object(attempt.parameters) && typeof attempt.parameters.language === 'string')
        original.asrLanguage = attempt.parameters.language
      const rendered = await this.render(original, id, caller, signal, undefined, record, observation)
      if(rendered.action==='selectionPrepared')return rendered
      if (rendered.action !== 'render') fail('RENDER_FAILED')
      const latest = await this.asrRecord({ action: 'read', task: request.task, operationId: request.operationId }, id, caller, signal)
      return {
        action: request.action,
        preparation: latest ? { ...this.preparationView(latest),requestedOperationId } : null,
        render: rendered.render,
      }
    }
    const attempt = record.attempts.find(item => item.attemptId === record.currentAttemptId)
    if (!attempt) fail('ASR_PREPARATION_CORRUPT')
    if (record.selection.request.selectionGoal && !record.cancelled && !record.render) {
      const selectionOffset = 'selectionOffset' in request ? request.selectionOffset : undefined
      const last=record.attempts.at(-1),transcribed=last?.result?.status==='TRANSCRIBED_NOT_QC'&&last.result.emptyResult===false
      // An active or unconfirmed writer stays an ordinary status read below, even after it recorded a transcription;
      // selection context needs a finished operation and, without a transcription, a quiescent attempt.
      if(!active&&(transcribed||this.writerQuiescent(record,id))){
        const context = transcribed && !last.processing && this.writerQuiescent(record, id)
          && this.bindings.canReadSealedSelection?.(record.selection)
          ? (await this.selectionEvidence(record,id,caller,signal,selectionOffset,true)).context
          : await this.preparedSelectionContext(record,id,caller,signal,selectionOffset)
        return {
          action:request.action,
          preparation:transcribed||attempt.hostAdopted?view():view(await this.observePreparation(record,id,caller,signal)),
          selection:context,
        }
      }
    }
    if (!active && !record.cancelled && !record.render && !attempt.hostAdopted) {
      const observed = await this.observePreparation(record, id, caller, signal)
      return { action: request.action, preparation: view(observed) }
    }
    return { action: request.action, preparation: view(undefined, !active) }
  }
  private async prepareRenderAsr(
    request: RenderRequest, operationId: string, selection: AsrSelection, id: Identity,
    caller: Caller | undefined, signal: AbortSignal, retry?: AsrPreparationRecord, failureObservation?: AsrFailureObservation): Promise<{ content: RendererInput['content'] & NonNullable<RendererInput['pauseAsr']>; review: AsrReviewEvidence }> {
    if (!this.bindings.prepareAsr || !this.bindings.asrRuntime) fail('INSTALLED_ASR_DEPENDENCY_UNBOUND')
    const migration = !!retry && request.operationId !== retry.operationId
    const reprocess = migration ? undefined : failureObservation?.result.reprocess
    const processing: AsrProcessing | undefined = retry && reprocess
      ? { kind: 'raw-reprocess', parentAttemptId: retry.currentAttemptId, processingRevision: this.bindings.asrRuntime.producer.sha256,
        runtime: clone(this.bindings.asrRuntime), parent: clone(reprocess) } : undefined
    const executionSelection = processing ? { ...selection, asrRuntime: processing.runtime } : selection
    const assertCurrent = () => this.checkAsrSelection(executionSelection, id, caller, signal, false, false, false)
    await this.checkAsrSelection(executionSelection, id, caller, signal, true)
    const attemptId = randomUUID()
    const record = await this.asrRecord({ action: 'begin', task: request.task, operationId: request.operationId, attemptId,
      selection, intentDigest: styleSha256(selection), writer: { pid: process.pid, instanceId: this.bootId },
      ...(retry ? migration ? {
        migrationFrom:{ operationId:retry.operationId,attemptId:retry.currentAttemptId,intentDigest:retry.intentDigest,failureObservation },
      } : { expectedAttemptId: retry.currentAttemptId, failureObservation } : {}), ...(processing ? { processing } : {}) }, id,
    caller, signal)
    if (!record || record.currentAttemptId !== attemptId) fail('ASR_PREPARATION_QUERY_REQUIRED')
    let adopted = false, acknowledged = false, adopting = false
    try {
      await assertCurrent()
      const result = await this.bindings.prepareAsr({
        task: request.task,
        operationId: operationId,
        attemptId,
        selection,
        ...(processing ? { processing } : {}),
      },
      { captured: id.captured, caller, signal, assertCurrent })
      await assertCurrent()
      const status = result.processSettled !== true ? 'UNKNOWN' : result.emptyResult ? 'FAILED' : result.status
      const errorCode = result.processSettled !== true ? 'ASR_WRITER_EXIT_UNCONFIRMED' : result.emptyResult ? 'ASR_EMPTY_RESULT' : result.code ?? null
      await this.asrRecord({ action: 'update', task: request.task, operationId: request.operationId, attemptId, result, status, errorCode }, id, caller, signal)
      acknowledged = true
      if (status !== 'TRANSCRIBED_NOT_QC') fail(errorCode ?? 'ASR_RESULT_NOT_COMMITTED')
      if (result.semanticQC !== 'UNVERIFIED' || result.emptyResult !== false || !Array.isArray(result.warnings)
        || !result.content?.transcriptRefs.length || !object(result.content.wav)) fail('ASR_RESULT_BINDING_MISMATCH')
      if (processing ? result.inference !== false || result.reusedInference !== true
        || result.parentAttemptId !== processing.parentAttemptId
        || result.processingRevision !== processing.processingRevision : result.inference !== true) fail('ASR_RESULT_BINDING_MISMATCH')
      for (const file of [...result.content.transcriptRefs, result.content.wav]) {
        if (!within(selection.cwd, file.path)) fail('ASR_RESULT_BINDING_MISMATCH')
        await this.pinnedContentFile(file)
      }
      const review: AsrReviewEvidence = { operationId: operationId, attemptId, status: 'TRANSCRIBED_NOT_QC',
        semanticQC: 'UNVERIFIED', warnings: clone(result.warnings), emptyResult: false }
      await this.checkAsrSelection(executionSelection, id, caller, signal, true)
      if(request.selectionGoal)return {
        content:{ ...selection.selected.content,transcripts:clone(result.content.transcriptRefs),wav:clone(result.content.wav) },
        review,
      }
      adopting = true
      await this.asrRecord({ action: 'adopt', task: request.task, operationId: request.operationId, attemptId, evidence: review }, id, caller, signal)
      adopted = true
      await assertCurrent()
      return {
        content: { ...selection.selected.content, transcripts: clone(result.content.transcriptRefs), wav: clone(result.content.wav) },
        review,
      }
    } catch (error) {
      if (adopting && !adopted) fail('ASR_ADOPTION_COMMIT_UNKNOWN')
      if (!adopted && !acknowledged) {
        // An unacknowledged write or child outcome never authorizes a retry or render.
        await this.asrRecord({ action: 'update', task: request.task, operationId: request.operationId, attemptId,
          status: 'UNKNOWN', errorCode: 'ASR_PREPARATION_UNKNOWN' }, id, caller).catch(() => { /* Preserve original evidence without treating readback as an acknowledgement. */ })
        if (error instanceof Error && 'code' in error && typeof error.code === 'string'
          && ['MEMBER_CHANGED', 'TASK_NOT_OWNED', 'SOURCE_CHANGED', 'SOURCE_NOT_AUTHORIZED', 'DRAFT_CONFLICT',
            'ASR_RUNTIME_CHANGED', 'ASR_RESULT_BINDING_MISMATCH', 'ASR_PREPARATION_BINDING_CHANGED'].includes(error.code)) throw error
        fail('ASR_PREPARATION_UNKNOWN')
      }
      throw error
    }
  }
  private async claimRender(request: RenderRequest, operationId: string, id: Identity, caller: Caller | undefined,
    admission: RenderAdmission) {
    const { ownerEpoch:_epoch,continuation,...input } = request
    const inputDigest = styleSha256(input)
    const { frameSeconds:_frame,...source } = Object.hasOwn(request, 'source') ? request.source : {}
    const sourceDigest = styleSha256({ task:request.task,source,sourcePlan:request.sourcePlan ?? null,
      sourceTracks:request.sourceTracks ?? null,redoOfVersion:request.redoOfVersion ?? null })
    const revision = await this.store.update(id.ownerKey,id.check,async (state) => {
      const task = await this.task(state,id,request.task,caller)
      const operations = task.renderOperations ??= {}, previous = operations[operationId]
      if (id.restoreCoverFrameAdmission) {
        const original = previous?.attempts[0]
        if (!previous || previous.revision !== 2 || previous.attempts.length !== 1 || previous.completedIngestResumed
          || original?.phase !== 'EFFECTS_POSSIBLE' || original.inputDigest !== inputDigest || original.sourceDigest !== sourceDigest
          || original.inputRevision !== state.defaultsRevision || task.versions.length) fail('RENDER_CONTINUATION_CONFLICT')
        previous.completedIngestResumed = true
        return previous.revision
      }
      if (continuation) {
        exact(continuation,['expectedRevision','originalInputDigest','inputRevision','successorInputDigest'])
        const original = previous?.attempts.at(-1)
        if (!previous || original?.phase !== 'REJECTED_BEFORE_MEDIA'
          || continuation.expectedRevision !== previous.revision || continuation.originalInputDigest !== original.inputDigest
          || continuation.inputRevision !== state.defaultsRevision || continuation.successorInputDigest !== inputDigest
          || sourceDigest !== original.sourceDigest) fail('RENDER_CONTINUATION_CONFLICT')
      } else if (previous) fail('RENDER_OPERATION_QUERY_REQUIRED')
      const attempt = { inputDigest,inputRevision:state.defaultsRevision,sourceDigest,phase:'CLAIMED' as const }
      const operation = previous ? {
        revision:previous.revision + 1,
        attempts:[...previous.attempts,attempt],
      } : { revision:1,attempts:[attempt] }
      operations[operationId] = operation
      return operation.revision
    })
    Object.assign(admission,{ revision,inputDigest,phase:id.restoreCoverFrameAdmission?'EFFECTS_POSSIBLE':'CLAIMED' })
  }
  private async settleRenderAdmission(request: RenderRequest, operationId: string, id: Identity, admission: RenderAdmission, phase: 'REJECTED_BEFORE_MEDIA' | 'EFFECTS_POSSIBLE') {
    if (admission.phase !== 'CLAIMED') fail('RENDER_CONTINUATION_CONFLICT')
    // Set this before attempting the durable transition: a write failure or lost
    // response cannot be recast as a safe pre-effect rejection.
    admission.phase = 'UNCONFIRMED'
    const proof = await this.store.update(id.ownerKey,id.check,(state) => {
      const operation = state.tasks[taskKey(request.task)]?.renderOperations?.[operationId]
      const attempt = operation?.attempts.at(-1)
      if (!operation || !attempt || operation.revision !== admission.revision || attempt.phase !== 'CLAIMED'
        || attempt.inputDigest !== admission.inputDigest) fail('RENDER_CONTINUATION_CONFLICT')
      attempt.phase = phase; operation.revision++
      return phase === 'REJECTED_BEFORE_MEDIA'
        ? { revision:operation.revision,inputDigest:attempt.inputDigest,inputRevision:attempt.inputRevision } : undefined
    })
    if (phase === 'EFFECTS_POSSIBLE') admission.phase = phase
    return proof
  }
  /**
  * Host adapter for render.
  * @param request - exact operation request
  * @param id - requested detail identity
  * @param caller - originating session or call identity
  * @param signal - caller cancellation for this operation
  * @param trusted - exact operation input
  * @param retry - exact operation input
  * @param failureObservation - exact operation input
  * @returns - Promise<Payload>
  */
  private async render(
    request: RenderRequest,
    id: Identity,
    caller: Caller | undefined,
    signal: AbortSignal,
    trusted?: TrustedRender,
    retry?: AsrPreparationRecord,
    failureObservation?: AsrFailureObservation,
  ): Promise<Payload> {
    if (!safeText(request.operationId)) fail('OPERATION_ID_REQUIRED')
    if (request.continuation && trusted) fail('RENDER_CONTINUATION_CONFLICT')
    if (request.writerContinuation !== undefined) {
      exact(request.writerContinuation,['recordId','preparedSha256'])
      if (typeof request.writerContinuation.recordId !== 'string' || typeof request.writerContinuation.preparedSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(request.writerContinuation.recordId) || !/^[a-f0-9]{64}$/.test(request.writerContinuation.preparedSha256)
        || request.continuation || request.sourcePlan || request.selectionPlan || trusted || retry
        || !this.bindings.checkRenderAdmission) fail('RENDER_WRITER_CONTINUATION_CONFLICT')
    }
    if(request.selectionPlan){
      retry=await this.asrRecord({ action:'read',task:request.task,operationId:request.operationId },id,caller,signal)??undefined
      if(!retry||!retry.render&&!this.writerQuiescent(retry,id))fail('SELECTION_PREPARATION_UNAVAILABLE')
    }
    const key = this.asrKey(id, request.task, request.operationId)
    if (this.asrOperations.has(key)) fail('ASR_PREPARATION_QUERY_REQUIRED')
    const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal])
    const admission: RenderAdmission = {}
    const operation = this.renderInternal(request, id, caller, combined, trusted, retry, failureObservation, admission, controller)
    const active = { controller, operation }
    this.asrOperations.set(key, active)
    let failure: unknown
    try { return await operation } catch(error) { failure=error }
    finally { if (this.asrOperations.get(key) === active) this.asrOperations.delete(key) }
    if (admission.phase === 'CLAIMED' && !request.writerContinuation) {
      const proof = await this.settleRenderAdmission(request,request.operationId,id,admission,'REJECTED_BEFORE_MEDIA')
      if (proof && failure instanceof Error && this.preMediaRejections instanceof WeakMap) this.preMediaRejections.set(failure, proof)
    }
    // A failed, settled speech attempt may be inspected visually after this
    // original operation exits. Its result remains FAILED; this does not retry it.
    if(request.selectionGoal&&!request.selectionPlan&&failure instanceof Error&&'code' in failure){
      id.check();signal.throwIfAborted()
      const record=await this.asrRecord({ action:'read',task:request.task,operationId:request.operationId },id,caller,signal)
      const attempt=record?.attempts.at(-1)
      const { ownerEpoch:_epoch,...original }=request
      if(record&&attempt?.attemptId===record.currentAttemptId&&attempt.status==='FAILED'
        &&attempt.result?.processSettled===true&&(attempt.result.status==='FAILED'||attempt.result.emptyResult===true)
        &&attempt.errorCode===failure.code&&(attempt.result.emptyResult?'ASR_EMPTY_RESULT':attempt.result.code)===failure.code
        &&canonicalJson(record.selection.request)===canonicalJson(original)){
        const context=await this.preparedSelectionContext(record,id,caller,signal)
        // The visual fallback keeps the failed preparation visible: the caller
        // must learn the settled speech failure code from this very response.
        const preparation=this.preparationView(record)
        const degraded:DegradedSelectionPayload={ action:'selectionPrepared',selection:context,preparation,
          warnings:[{ code:preparation.errorCode??'ASR_WORKER_FAILED' }] }
        return degraded
      }
    }
    throw failure
  }
  private async publicationReceipt(request: RenderRequest, reservation: ExecutionReservation, input: RendererInput, result: RendererResult,
    requestDigest: string, asr: AsrReviewEvidence | undefined, id: Identity, caller?: Caller,
    checkAccess?: (verifyBytes?: boolean) => Promise<void>,
    trusted?: TrustedRender): Promise<{ receipt: RenderReceipt; manifest: string }> {
    const runRoot = input.outputRoot, version = reservation.version, requestSha256 = this.bindings.requestSha256(input)
    const artifacts = await this.verifyResult(
      result, input, requestSha256, id, caller, checkAccess, trusted?.asr?.operationId, trusted?.historicalProducer,
    )
    const snapshotBytes = await readFile(join(runRoot, 'snapshot.json'), { flag: readFlags })
    if (snapshotBytes.toString() !== canonicalJson(input.snapshot)) fail('SNAPSHOT_CHANGED')
    const snapshot = { id: input.snapshot.id, sha256: input.snapshot.sha256, path: 'snapshot.json', file_sha256: sha(snapshotBytes) }
    const facts = renderFacts(result, input, artifacts, requestDigest, asr)
    const platforms: Record<string, { covers: Record<string, { path: string; sha256: string; orientation: 'vertical' | 'horizontal'; snapshot_sha256: string }>; copy?:{ path:string;sha256:string }; short_title_status?: 'NEEDS_INPUT' }> = {}
    for (const artifact of artifacts.filter(item => item.kind === 'cover')) {
      if (!artifact.platform || !artifact.orientation) fail('RENDER_FAILED')
      const entry = platforms[artifact.platform] ??= { covers: {} }
      entry.covers[artifact.orientation === 'vertical' ? 'portrait_3_4' : 'landscape_4_3'] = { path: artifact.path, sha256: artifact.sha256, orientation: artifact.orientation, snapshot_sha256: input.snapshot.sha256 }
    }
    for (const cover of trusted?.subtitleCoverPins ?? input.reusedCovers ?? []) {
      await pinnedFile(cover,true); id.check()
      const target = validateTarget({ kind:'cover', platform:cover.platform, orientation:cover.orientation })
      if (target.kind !== 'cover' || typeof cover.snapshotSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(cover.snapshotSha256))
        fail('COVER_VERSION_BINDING_INVALID')
      const entry = platforms[target.platform] ??= { covers:{} }
      entry.covers[target.orientation === 'vertical' ? 'portrait_3_4' : 'landscape_4_3'] = {
        path:relative(runRoot,cover.path),sha256:cover.sha256,orientation:target.orientation,snapshot_sha256:cover.snapshotSha256 }
    }
    for(const artifact of artifacts.filter(item=>item.role==='platform-copy')){
      if (!artifact.platform) fail('RENDER_FAILED')
      const entry = platforms[artifact.platform] ??= { covers:{} }
      entry.copy={ path:artifact.path,sha256:artifact.sha256 }
    }
    const channel = platforms.wechat_channels
    if (channel) {
      const title = input.content.platformCopy?.wechat_channels?.title
      if (!channel.copy || !title || wechatShortTitleIssue(title)) {
        delete channel.copy
        channel.short_title_status = 'NEEDS_INPUT'
      }
    }
    const linkage = { work_id: reservation.workId, display_id: reservation.displayId,
      operation_id: reservation.operationId, reservation_id: reservation.reservationId }
    // The publisher consumes the selected output pin, never the original source.
    const finals = artifacts.filter(item => item.kind === 'video' && item.role !== 'edited-master')
    const videos = finals.length ? finals : artifacts.filter(item => ['video', 'master'].includes(item.kind) && item.role === 'edited-master')
    if (videos.length > 1) fail('PUBLICATION_VIDEO_AMBIGUOUS')
    let video = videos[0] ? { path: videos[0].path, sha256: videos[0].sha256 } : undefined
    if (trusted?.publicationVideo) {
      const inherited = clone(trusted.publicationVideo)
      if (videos.length || !input.snapshot.targets.length && !input.reusedCovers || input.snapshot.targets.some(target=>target.kind!=='cover')
        || input.editing || input.source.kind!=='video' || inherited.workId!==reservation.workId
        || inherited.version!==request.redoOfVersion || inherited.version>=version
        || input.source.path!==inherited.path || input.source.sha256!==inherited.sha256) fail('COVER_VERSION_BINDING_INVALID')
      await trusted.assertCurrent(); id.check()
      await pinnedFile(inherited,true); id.check()
      await trusted.assertCurrent(); id.check()
      if (canonicalJson(trusted.publicationVideo)!==canonicalJson(inherited)) fail('COVER_VERSION_BINDING_INVALID')
      // The old output stays in its original run; work_id + redo_of_version retain its lineage.
      video={ path:relative(runRoot,inherited.path),sha256:inherited.sha256 }
    }
    const manifest = { ...linkage, schema_version: 'baishang-video-settings-manifest.v1', package_id: request.task.taskId, session_id: request.task.sessionId, task_id: request.task.taskId, version, redo_of_version: request.redoOfVersion ?? null, snapshot, request_sha256: requestSha256, artifacts, platforms, facts, ...(video ? { video } : {}), ...(result.editing ? { editing: result.editing } : {}) }
    const manifestBytes = canonicalJson(manifest)
    const receipt: RenderReceipt = { ...linkage, schema_version: 'baishang-video-settings-render.v1', session_id: request.task.sessionId, task_id: request.task.taskId, version, redo_of_version: request.redoOfVersion ?? null, snapshot, request_sha256: requestSha256, output_root: runRoot, artifacts, manifest_path: 'manifest.json', manifest_sha256: sha(manifestBytes), facts, ...(result.editing ? { editing: clone(result.editing) } : {}) }
    return { receipt, manifest: manifestBytes }
  }
  /** Keep the original upload grants alongside the Store epoch; never replace them after selection. */
  private async captureCommitAuthority(id: Identity, sessionId: string, caller: Caller | undefined, signal: AbortSignal,
    expectedRevision?: number, expectedUploads?: JsonValue, expectedDependencies?: JsonValue) {
    const cwd = this.owned(id, sessionId, false).cwd
    if (expectedRevision !== undefined && (!Array.isArray(expectedUploads) || expectedUploads.length > 16
      || !Array.isArray(expectedDependencies) || expectedDependencies.length > 128)) fail('SOURCE_AUTHORITY_REQUIRED')
    const uploads = new Map<string, { binding: JsonValue; check(): unknown }>()
    let sealed = expectedRevision !== undefined, failed = false, failure: unknown
    const check = () => {
      if (failed) throw failure
      try {
        id.check(); signal.throwIfAborted()
        if (this.owned(id, sessionId, false).cwd !== cwd || caller && this.owned(id, caller.sessionId, false).cwd !== cwd) fail('TASK_WORKSPACE_CHANGED')
        for (const upload of uploads.values()) if (upload.check() !== undefined) fail('SOURCE_AUTHORITY_REQUIRED')
      } catch (error) { failed = true; failure = error; throw error }
    }
    const capture = (uploadSession: string, receiptId: string, expected?: JsonValue) => {
      check()
      const key = canonicalJson([uploadSession, receiptId])
      if (uploads.has(key)) { if (expected !== undefined) fail('SOURCE_AUTHORITY_REQUIRED'); return }
      if (sealed && expected === undefined || uploads.size >= 16 || !this.bindings.captureUploadAuthority) fail('SOURCE_AUTHORITY_REQUIRED')
      const captured = this.bindings.captureUploadAuthority(uploadSession, receiptId, expected)
      if (typeof captured !== 'object' || Object.is(captured, null) || typeof captured.check !== 'function' || !object(captured.binding)
        || captured.binding.sessionId !== uploadSession || captured.binding.receiptId !== receiptId) fail('SOURCE_AUTHORITY_REQUIRED')
      const binding = clone(captured.binding)
      if (expected !== undefined && canonicalJson(binding) !== canonicalJson(expected)) fail('SOURCE_AUTHORITY_REQUIRED')
      uploads.set(key, { binding, check: captured.check.bind(captured) })
      check()
    }
    if (Array.isArray(expectedUploads)) for (const binding of expectedUploads) {
      if (!object(binding) || !safeText(binding.sessionId) || !safeText(binding.receiptId)) fail('SOURCE_AUTHORITY_REQUIRED')
      capture(binding.sessionId, binding.receiptId, binding)
    }
    const settings = await this.store.captureAuthority(
      id.ownerKey,
      check,
      expectedRevision,
      expectedRevision !== undefined && Array.isArray(expectedDependencies) ? { expected: expectedDependencies } : {},
    )
    const dependencyKeys = new Set((settings.dependencies as { key: string }[]).map(item => item.key))
    const uploadBindings = (): JsonValue => [...uploads.entries()].sort(
      ([a], [b]) => a < b ? -1 : a > b ? 1 : 0,
    ).map(([, upload]) => clone(upload.binding))
    const guard = Object.freeze({ revision: settings.revision, get uploadBindings() { return uploadBindings() },
      get dependencies() { return settings.dependencies }, check: settings.check })
    const retained: Identity = { ...id, check: guard.check, retainDependency: (key) => {
      if (sealed && !dependencyKeys.has(key)) fail('SOURCE_AUTHORITY_REQUIRED')
      settings.retainDependency(key); dependencyKeys.add(key)
    }, retainUpload: (source) => {
      guard.check()
      if (source.scope !== 'member-default-audio' && source.receiptId) capture(source.sessionId, source.receiptId)
      guard.check()
    } }
    return { id: retained, guard, seal() { guard.check(); sealed = true } }
  }
  private async recoverPublication(request: RenderRequest, reservation: ExecutionReservation, requestDigest: string,
    asr: AsrReviewEvidence | undefined,
    id: Identity, caller: Caller | undefined, signal: AbortSignal, trusted?: TrustedRender, extraCheck?: () => Promise<void>,
    expectedAuthorityRevision?: number, expectedUploadBindings?: JsonValue, expectedDependencies?: JsonValue): Promise<Payload> {
    const check = async (verifyBytes = true): Promise<void> => { id.check(); signal.throwIfAborted()
      if (trusted) await trusted.assertCurrent(verifyBytes); if (extraCheck) await extraCheck(); id.check(); signal.throwIfAborted() }
    await check()
    let receipt = reservation.receipt
    if (!receipt) {
      if (expectedAuthorityRevision === undefined || !Number.isSafeInteger(expectedAuthorityRevision) || expectedAuthorityRevision < 0) fail('SOURCE_AUTHORITY_REQUIRED')
      const authority = await this.captureCommitAuthority(
        id,
        request.task.sessionId,
        caller,
        signal,
        expectedAuthorityRevision,
        expectedUploadBindings,
        expectedDependencies,
      )
      const commitAuthority = authority.guard
      id = authority.id
      if (trusted?.retainInputs) { await trusted.retainInputs(id); id.check() }
      if (!this.bindings.recoverArtifactPublication || !this.bindings.ingestExecution) fail('RENDER_COMMIT_UNKNOWN')
      const action = trusted?.workActionRequest
      const reconcileCancellation = request.recoveryOnly === true && object(action)
        && (action.action === 'repair' || action.action === 'reviseSubtitle') && action.operationId === reservation.operationId
        && action.workId === reservation.workId && reservation.status === 'PROCESSING'
      const recovered = await this.bindings.recoverArtifactPublication(reservation, { recoveryOnly:request.recoveryOnly===true,
        reconcileCancellation, task: request.task, cwd: this.owned(id, request.task.sessionId).cwd,
        requestDigest, captured: id.captured, signal, assertCurrent: () => check(false),
        prepare: async (input, result, confirmedWriter) => {
          await check()
          if (input.mode !== 'final' || input.snapshot.ownerKey !== id.ownerKey || input.snapshot.workId !== reservation.workId
            || input.snapshot.operationId !== reservation.operationId || input.snapshot.reservationId !== reservation.reservationId
            || input.snapshot.sessionId !== request.task.sessionId || input.snapshot.taskId !== request.task.taskId || input.snapshot.version !== reservation.version) fail('INVALID_RESERVATION')
          const access = async (verifyBytes = true): Promise<void> => { await check(verifyBytes); await this.inputAccess(
            input,
            id,
            trusted ? undefined : caller,
            true,
            verifyBytes,
          ); await check(verifyBytes) }
          return this.publicationReceipt(
            request,
            reservation,
            input,
            result,
            requestDigest,
            asr,
            confirmedWriter ? { ...id,confirmedWriter } : id,
            caller,
            access,
            trusted,
          )
        },
      })
      await check()
      if ('failureCode' in recovered) {
        if (!reconcileCancellation || !Object.is(recovered.failureCode, 'RENDER_CANCELLED')) fail('RENDER_COMMIT_UNKNOWN')
        const payload = { code: recovered.failureCode }
        const eventId = styleSha256({ operationId: reservation.operationId, kind: 'failed', payload })
        // Leave the public operation queryable if a crash interrupts the local status update.
        await this.store.update(id.ownerKey, id.check, (current) => {
          const entry = current.tasks[taskKey(request.task)]?.versions.find(item => item.version === reservation.version)
          if (!entry || entry.workId !== reservation.workId || entry.operationId !== reservation.operationId
            || entry.reservationId !== reservation.reservationId || entry.requestDigest !== requestDigest
            || entry.receipt || entry.status === 'RENDERED') fail('EXECUTION_BINDING_CHANGED')
          entry.status = 'FAILED'
        })
        await check(false)
        await this.bindings.ingestExecution({ eventId, operationId: reservation.operationId, workId: reservation.workId,
          version: reservation.version, kind: 'failed', at: new Date().toISOString(), requestDigest, payload },
        id.captured, signal, caller ?? { sessionId: request.task.sessionId })
        fail('RENDER_CANCELLED')
      }
      const payload = { receipt: boundedJson(recovered.receipt), artifactPublication: recovered.artifactPublication }
      const eventId = styleSha256({ operationId: reservation.operationId, kind: 'media_completed', payload })
      try { await this.bindings.ingestExecution({ eventId, operationId: reservation.operationId, workId: reservation.workId,
        version: reservation.version,
        kind: 'media_completed', at: new Date().toISOString(), requestDigest, payload }, id.captured, signal, caller ?? { sessionId: request.task.sessionId }, commitAuthority); await check() }
      catch { fail('RENDER_COMMIT_UNKNOWN') }
      receipt = recovered.receipt
    }
    const completed = receipt
    await this.store.update(id.ownerKey, id.check, (current) => {
      const entry = current.tasks[taskKey(request.task)]?.versions.find(entry => entry.version === reservation.version)
      if (!entry || entry.operationId !== reservation.operationId || entry.reservationId !== reservation.reservationId || entry.status === 'FAILED') fail('TASK_VERSION_NOT_FOUND')
      entry.status = 'RENDERED'; entry.receipt = completed
    })
    await check(); return { action: 'render', render: completed }
  }
  private async renderInternal(
    request: RenderRequest,
    id: Identity,
    caller: Caller | undefined,
    signal: AbortSignal,
    trusted?: TrustedRender,
    retry?: AsrPreparationRecord,
    failureObservation?: AsrFailureObservation,
    admission?: RenderAdmission,
    renderController?: AbortController,
  ): Promise<Payload> {
    const ownerCheck = id.check; id = { ...id, check: () => { ownerCheck(); signal.throwIfAborted() } }
    checkTask(request.task)
    if (trusted) await trusted.assertCurrent()
    const session = this.owned(id, request.task.sessionId), caps = await this.bindings.capabilities(); id.check()
    let clip = this.clip(trusted?.clip ?? request.clip)
    if (request.outputDirectory !== undefined) {
      if (!safeText(request.outputDirectory) || !isAbsolute(request.outputDirectory) || resolve(request.outputDirectory) !== request.outputDirectory) fail('OUTPUT_DIRECTORY_INVALID')
      let existing = request.outputDirectory
      while (true) {
        try { await lstat(existing); break }
        catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT') || dirname(existing) === existing) throw error
          existing = dirname(existing)
        }
      }
      const canonicalParent = await realpath(existing)
      if (!(await lstat(canonicalParent)).isDirectory()) fail('OUTPUT_DIRECTORY_INVALID')
      request = { ...request, outputDirectory: resolve(canonicalParent, relative(existing, request.outputDirectory)) }
      id.check(); signal.throwIfAborted()
    }
    if (!Array.isArray(request.targets) || request.targets.length < 1 && !trusted?.reusedCovers || request.targets.length > 10) fail('INVALID_STYLE')
    request.targets.forEach(validateTarget)
    if (request.targets.filter(target => target.kind === 'subtitle').length > 1) fail('INVALID_STYLE')
    if (request.targets.some(target => target.kind === 'generation')) fail('GENERATION_INSPECT_ONLY')
    if (!this.bindings.reserveExecution || !this.bindings.ingestExecution) fail('EXECUTION_RESERVATION_UNAVAILABLE')
    if (!safeText(request.operationId)) fail('OPERATION_ID_REQUIRED')
    const operationId = request.operationId
    if(request.dialogueReview!==undefined&&(!Object.is(request.dialogueReview, true)||!request.selectionGoal||!request.targets.some(t=>t.kind==='subtitle')))fail('DIALOGUE_REVIEW_REQUIRED')
    if(request.selectionGoal!==undefined&&(!safeText(request.selectionGoal,4096)||!request.selectionGoal.trim()))fail('INVALID_REQUEST')
    const requestedSource = Object.hasOwn(request, 'source') ? request.source : undefined
    const renderSource = requestedSource ?? (trusted?.source ? { path: trusted.source.path, sha256: trusted.source.sha256 } : undefined)
    if (!renderSource || 'sampleId' in renderSource || trusted?.sourceBinding && 'sampleId' in trusted.sourceBinding) fail('SAMPLE_PREVIEW_ONLY')
    const { ownerEpoch: _requestOwnerEpoch, recoveryOnly, ...originalRenderRequest } = request
    const renderRequestDigest = styleSha256({ request: originalRenderRequest, workActionRequest: trusted?.workActionRequest ?? null })
    // Query the already reserved operation before ingest or ASR can start again.
    const previousExecution = await this.bindings.lookupExecution?.(
      { task: request.task, operationId: operationId, renderRequestDigest },
      id.captured,
      caller,
      signal,
    )
    id.check(); signal.throwIfAborted()
    if (previousExecution) {
      if (typeof previousExecution.assertCurrent !== 'function') fail('EXECUTION_BINDING_CHANGED')
      const saved = previousExecution.snapshot
      if (!object(saved)) fail('SNAPSHOT_MISMATCH')
      let asr: AsrReviewEvidence | undefined
      if (saved.asr != null) {
        if (!object(saved.asr)) fail('SNAPSHOT_MISMATCH')
        const { operationId, attemptId, status, semanticQC, emptyResult, warnings } = saved.asr
        if (typeof operationId !== 'string' || typeof attemptId !== 'string' || status !== 'TRANSCRIBED_NOT_QC'
          || semanticQC !== 'UNVERIFIED' || emptyResult !== false || !Array.isArray(warnings)) fail('SNAPSHOT_MISMATCH')
        asr = { operationId, attemptId, status, semanticQC, emptyResult, warnings }
      }
      return this.recoverPublication(request, previousExecution.reservation, previousExecution.requestDigest,
        asr, id, caller, signal, trusted, previousExecution.assertCurrent.bind(previousExecution),
        previousExecution.inputAuthorityRevision, previousExecution.inputUploadBindings, previousExecution.inputAuthorityDependencies)
    }
    if (recoveryOnly) fail('EXECUTION_BINDING_UNAVAILABLE')
    const issuedState = await this.store.read(id.ownerKey, id.check); id.check()
    const issuedCwd = issuedState.tasks[taskKey(request.task)]?.issued?.cwd
    const executionCwd = issuedCwd !== undefined && issuedCwd !== session.cwd ? session.cwd : undefined
    // New migrated versions bind their current default output explicitly. Saved
    // operations are looked up above before changing any prospective inputs.
    if (executionCwd !== undefined && request.outputDirectory === undefined)
      request = { ...request, outputDirectory: join(executionCwd, 'media-output') }
    if (!trusted && !retry && this.bindings.asrPreparation) {
      const previous = await this.asrRecord({ action: 'read', task: request.task, operationId: operationId }, id, caller, signal)
      if(previous){
        const { ownerEpoch:_owner,...original }=request
        if(request.selectionGoal&&canonicalJson(original)===canonicalJson(previous.selection.request)){
          const context=await this.preparedSelectionContext(previous,id,caller,signal,0,renderController)
          return { action:'selectionPrepared',selection:context }
        }
        fail('ASR_PREPARATION_QUERY_REQUIRED')
      }
    }
    // Validate each original source before claiming the compose operation. A
    // deterministic word-boundary rejection has no writer/admission to replay.
    let sourceSelections: Awaited<ReturnType<VideoSettingsEngine['checkedSelectionSources']>> | undefined
    if(request.selectionSources){
      try { sourceSelections=await this.checkedSelectionSources(request,id,caller,signal) }
      catch(error){
        if (error instanceof Rejected && error.code === 'SELECTION_CROSSES_WORD' && this.selectionInputRejections instanceof WeakSet) this.selectionInputRejections.add(error)
        throw error
      }
    }
    let completedIngest: MediaIngest | undefined
    if (id.restoreCoverFrameAdmission) {
      const source = requestedSource
      if (trusted || retry || request.continuation || request.writerContinuation || request.selectionPlan || request.selectionGoal
        || request.sourcePlan || !source || !('path' in source) || typeof source.frameSeconds !== 'number'
        || !/^generation-postprocess-[a-f0-9]{64}-recovery-1$/.test(operationId)
        || !this.bindings.readCompletedGenerationIngest || !this.bindings.lookupExecution || !this.bindings.asrPreparation) fail('RENDER_CONTINUATION_CONFLICT')
      completedIngest = await this.bindings.readCompletedGenerationIngest(
        request,
        { captured:id.captured,...(caller?{ caller }:{}),signal,assertCurrent:id.check },
      )
      if (!object(completedIngest) || !object(completedIngest.originalSource) || !Object.is(completedIngest.originalSource.kind, 'video')
        || completedIngest.originalSource.path !== source.path
        || completedIngest.originalSource.sha256 !== source.sha256) fail('SOURCE_CHANGED')
      id.check(); signal.throwIfAborted()
    } else if (!trusted && !retry && this.bindings.checkRenderAdmission) {
      await this.bindings.checkRenderAdmission(
        request,
        { captured:id.captured,...(caller?{ caller }:{}),signal,assertCurrent:id.check },
      );id.check()
    }
    // A new cover operation can validate its resolved inputs before recording an attempt.
    // Previously claimed operations still enter their original continuation/CAS check first.
    const preflightCover = !trusted && !retry && !!admission && !request.continuation && !id.restoreCoverFrameAdmission
      && !request.selectionGoal && request.targets.some(target => target.kind === 'cover')
      && !issuedState.tasks[taskKey(request.task)]?.renderOperations?.[operationId]
    if (!trusted && !retry && admission && !preflightCover) await this.claimRender(request,operationId,id,caller,admission)
    if(request.selectionPlan){
      if (!retry) fail('SELECTION_PREPARATION_UNAVAILABLE')
      retry=await this.completeSelection(request,retry,id,caller,signal,renderController)
    }
    if(retry?.selectionPlan)clip=visualFullSourceProjection(
      retry.selection.request,
      retry.selection.selected,
      retry.selectionPlan,
    )?.clip??clip
    if(retry?.selectionPlan&&retry.selection.selected.content.subtitleCues?.length)clip=undefined
    const authority = await this.captureCommitAuthority(id, request.task.sessionId, caller, signal)
    const commitAuthority = authority.guard
    id = authority.id
    if (trusted?.retainInputs) { await trusted.retainInputs(id); id.check() }
    const migration = !!retry && operationId !== retry.operationId
    const trustedTaskState = (state: VideoSettingsState): TaskState => state.tasks[taskKey(request.task)] ??= {
      task: clone(request.task), overrides: {}, versions: [],
    }
    const selected: RenderSelection = retry
      ? retry.selectionPlan ? materializeSelectionCover(retry,retry.selectionPlan) : clone(retry.selection.selected)
      : await this.store.update(id.ownerKey, id.check,
        async (current) => {
          const task = trusted ? trustedTaskState(current) : await this.task(current, id, request.task, caller)
          if (!this.bindings.reserveExecution && request.redoOfVersion !== undefined && !task.versions.some(item => item.version === request.redoOfVersion)) fail('TASK_VERSION_NOT_FOUND')
          const base = trusted ? { styles: trusted.styles, revision: trusted.defaultsRevision } : await this.taskStyles(
            task,
            id,
            caller,
            request.redoOfVersion,
            request.targets,
            memberDefaults(current),
            renderSource,
          )
          let styles = clone(base.styles)
          // A cover revision consumes the finished video; its new snapshot must not
          // ask the source-access check to reapply the parent's editing settings.
          if (trusted?.editing === null && request.targets.every(target => target.kind === 'cover')) delete styles.editing
          if (!trusted && request.redoOfVersion === undefined) for (const [key, style] of Object.entries(task.overrides)) styles =
            setStyle(styles, targetFromKey(key), style)
          for (const ref of request.draftRefs ?? []) {
            const draft = this.draft(current, ref, caller, id)
            if (object(trusted?.workActionRequest) && (trusted.workActionRequest.musicOnly === true || trusted.workActionRequest.action === 'reviseSubtitle')) {
              const baseline = styles.editing, edited = draft.style as EditingPreferences
              if (draft.scope !== 'task' || canonicalJson(draft.task) !== canonicalJson(request.task) || draft.target.kind !== 'editing' || !baseline
                || canonicalJson({ ...edited, audio:{ ...edited.audio,music:baseline.audio.music } }) !== canonicalJson(baseline)) fail('MUSIC_DRAFT_MISMATCH')
            }
            if (caller?.tool && draft.target.kind === 'cover'
              && canonicalJson(draft.style) !== canonicalJson(styles.covers[draft.target.platform]?.[draft.target.orientation])) fail('COVER_SETTINGS_UI_REQUIRED')
            if (trusted?.editing === null && request.targets.every(target => target.kind === 'cover')
              && (draft.scope !== 'task' || canonicalJson(draft.task) !== canonicalJson(request.task) || draft.target.kind !== 'cover'
                || !request.targets.some(target => targetKey(target) === targetKey(draft.target)))) fail('INVALID_REQUEST')
            styles = setStyle(styles, draft.target, draft.style)
          }
          // Materialize requested editing and subtitle ratios so new frozen requests never depend on a later default.
          if (request.sourceCopy) {
            const editing = classicEditing()
            editing.pause = 'preserve'
            const loudness = editing.audio.loudness ?? fail('INVALID_STYLE')
            loudness.enabled = false
            styles = setStyle(styles, { kind:'editing' }, { ...editing, outputEncoding:{ codec:'source-copy' } })
          }
          for (const target of request.targets) if (target.kind === 'editing' || target.kind === 'subtitle' && target.ratio)
            styles = setStyle(styles, target, getStyle(styles, target))
          executionAudio(styles)
          validateStyles(styles)
          if (trusted || request.targets.some(target => target.kind === 'editing')) assertOriginalColor(styles, request.targets, trusted?.source.kind)
          const fonts = await this.fonts(styles, trusted?.reusedCovers ? [] : request.targets, caps); id.check()
          const source = trusted ? clone(trusted.source) : await this.source(current, renderSource, id, caps, caller,
            request.task.sessionId,
            (source) => { assertOriginalColor(styles, request.targets, source.kind) })
          if (caps.samples.some(sample => sample.source.path === source.path && sample.source.sha256 === source.sha256)) fail('SAMPLE_PREVIEW_ONLY')
          const content = trusted ? clone(trusted.content) : await this.content(request.content, id, caller, renderSource, caps)
          const editing = trusted && trusted.editing !== undefined ? trusted.editing ?? undefined : await this.editing(
            current,
            styles,
            request.targets,
            id,
            trusted ? undefined : caller,
            request.task.sessionId,
            source.kind,
          )
          if (trusted) await trusted.assertCurrent()
          return {
            styles,
            fonts,
            source,
            content,
            ...(trusted?.composition ? { composition:clone(trusted.composition) } : {}),
            ...(trusted?.ingest ? { ingest: clone(trusted.ingest) } : {}),
            ...(editing ? { editing } : {}),
            defaultsRevision: base.revision,
          }
        })
    if (!trusted?.reusedCovers && (!request.selectionGoal || retry?.selectionPlan)) {
      try { validateCoverIntent(selected.content, selected.source, selected.styles, request.targets) }
      catch (error) {
        if (preflightCover && error instanceof Rejected && this.selectionInputRejections instanceof WeakSet) {
          this.selectionInputRejections.add(error)
        }
        throw error
      }
    }
    if (preflightCover) await this.claimRender(request, operationId, id, caller, admission)
    let dialogueRevision: SubtitleRevision | undefined
    if(retry?.selectionPlan){
      const visual='basis' in retry.selectionPlan
      if(!selected.editing||!selected.styles.editing||!visual&&!retry.attempts.at(-1)?.hostAdopted)fail('SELECTION_PREPARATION_UNAVAILABLE')
      selected.fonts=await this.fonts(selected.styles,request.targets,caps)
      selected.editing.selection={ mode:visual?'keep':'keep-words',ranges:clone(visualFullSourceProjection(retry.selection.request,retry.selection.selected,retry.selectionPlan)?.ranges??retry.selectionPlan.ranges) }
      selected.styles.editing.selection=clone(selected.editing.selection)
      // The model's explicit visual ranges replace speech-based pause removal
      // for this execution only; keep the source audio and original ASR facts.
      if(visual){selected.editing.pause='preserve';selected.styles.editing.pause='preserve'}
      // ASR is evidence for selecting the cover. Authored timing remains authored
      // and is not replaced by, or mixed with, the analysis transcript.
      if(!visual&&!selected.content.subtitleCues?.length) {
        const content=retry.attempts.at(-1)?.result?.content
        if (!content) fail('SELECTION_PREPARATION_UNAVAILABLE')
        selected.content={
          ...selected.content,
          transcripts:clone(content.transcriptRefs),
          wav:clone(content.wav),
        }
      }
      if(retry.selectionPlan.dialogue){
        const { transcripts, wav } = selected.content
        if (!transcripts || !wav) fail('SELECTION_PREPARATION_UNAVAILABLE')
        const { words }=await this.readTranscriptWords(
          transcripts,
          wav,
          path=>readFile(path,{ flag:readFlags }),
          async()=>{id.check();signal.throwIfAborted();return Promise.resolve()},
        )
        const replacements=compileDialoguePlan(
          retry.selectionPlan.dialogue,
          { task:request.task,operationId:operationId,sourceSha256:selected.source.sha256,wavSha256:wav.sha256 },
          words,
          retry.selectionPlan.ranges,
        )
        if(replacements.length)dialogueRevision={
          originalMaster:{ path:selected.source.path,sha256:selected.source.sha256 },
          baseTranscriptRefs:clone(transcripts),
          replacements,
        }
      }
    }
    if(request.selectionGoal&&!retry?.selectionPlan){
      if(selected.content.transcripts?.length||selected.content.wav||!selected.editing)
        fail('SELECTION_REQUIRES_UNPLANNED_ASR')
      // A new content goal selects from the source again, not the prior version's keep ranges.
      delete selected.editing.selection
      if(selected.styles.editing)delete selected.styles.editing.selection
    }
    if(migration && retry) {
      const oldAsr = retry.selection.asrRuntime, currentAsr = this.bindings.asrRuntime
      // Correcting only the ASR manifest keeps the original media clock. The
      // normal verifyIngest below still verifies its bytes and historical binding.
      const keepIngest = selected.ingest && !selected.composition && failureObservation?.result.code === 'ASR_RESOURCE_CHANGED'
        && canonicalJson(retry.selection.runtime) === canonicalJson(this.bindings.runtime)
        && oldAsr.runtimeManifest.path === currentAsr?.runtimeManifest.path
          && oldAsr.runtimeManifest.sha256 !== currentAsr.runtimeManifest.sha256
        && canonicalJson(oldAsr.worker) === canonicalJson(currentAsr.worker)
        && canonicalJson(oldAsr.producer) === canonicalJson(currentAsr.producer)
      if (!keepIngest) {
        selected.source = {
          ...clone(selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source),
          ...(selected.source.frameSeconds === undefined ? {} : { frameSeconds:selected.source.frameSeconds }),
        }
        delete selected.ingest; delete selected.composition
      }
      executionAudio(selected.styles)
      if(selected.editing && !Object.hasOwn(selected.editing.audio,'loudness')) {
        if (!selected.styles.editing) fail('INVALID_STYLE')
        selected.editing.audio.loudness=clone(selected.styles.editing.audio.loudness ?? fail('INVALID_STYLE'))
      }
      validateStyles(selected.styles)
      selected.fonts=await this.fonts(selected.styles,request.targets,caps)
    }
    assertOriginalColor(
      selected.styles,
      request.targets,
      (selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source).kind,
    )
    // Full-byte scoped dependency checks stay live; unrelated history is read once.
    let ingestAccessState: VideoSettingsState | undefined
    const checkIngestAccess = async (): Promise<void> => {
      id.check(); signal.throwIfAborted()
      if(sourceSelections)await sourceSelections.assertCurrent()
      const current = ingestAccessState ?? await this.store.read(id.ownerKey, id.check)
      for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id)
      const currentSession = this.owned(id, request.task.sessionId, false)
      if (currentSession.cwd !== session.cwd) fail('TASK_WORKSPACE_CHANGED')
      const original = selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source
      const binding = trusted?.sourceBinding ?? retry?.selection.sourceBinding ?? renderSource
      if ('sourceId' in binding) {
        const stored = await this.authorizedSource(current, binding.sourceId, id, trusted ? undefined : caller, session.id, false)
        if (stored.path !== original.path || stored.sha256 !== original.sha256 || stored.sessionId !== session.id) fail('SOURCE_NOT_AUTHORIZED')
      }
      // The frozen selection input and an authorized plan's derived editing are each compared at their own stage.
      for (const stage of retry?.selectionPlan ? [retry.selection.selected, selected] : [selected]) {
        const expected = clone(stage.editing ?? null)
        const expectedPreferences = this.editingPreferences(expected)
        const editing = trusted?.editing === null ? undefined : await this.editing(
          current,
          stage.styles,
          request.targets,
          id,
          trusted ? undefined : caller,
          session.id,
          original.kind,
          false,
        )
        if (canonicalJson(editing ?? null) !== canonicalJson(expectedPreferences)
          || canonicalJson(stage.editing ?? null) !== canonicalJson(expected)) fail('SOURCE_CHANGED')
      }
      if (trusted) await trusted.assertCurrent(false)
      id.check(); signal.throwIfAborted()
      ingestAccessState ??= current
    }
    const tickIngestAccess = async (): Promise<void> => { signal.throwIfAborted();return Promise.resolve() }
    await checkIngestAccess()
    if (trusted) await trusted.assertCurrent()
    if (retry && !migration && selected.source.kind === 'video' && !selected.ingest) fail('EDIT_INGEST_LEGACY_RETRY_UNSUPPORTED')
    if (request.writerContinuation && (selected.ingest || selected.composition || selected.source.kind !== 'video'
      || !request.targets.some(target=>target.kind==='editing'||target.kind==='subtitle'))) fail('RENDER_WRITER_CONTINUATION_CONFLICT')
    if (admission?.phase === 'CLAIMED') await this.settleRenderAdmission(request,operationId,id,admission,'EFFECTS_POSSIBLE')
    if (request.sourcePlan && !selected.composition) {
      if (retry && !migration || trusted || selected.source.kind !== 'video') fail('EDIT_COMPOSITION_INVALID')
      const primarySource = { kind:'video' as const,path:selected.source.path,sha256:selected.source.sha256 }
      const primaryInfo = await this.bindings.inspectSource(
        primarySource,
        { signal,assertCurrent:checkIngestAccess,...(request.sourceTracks?{ sourceTracks:request.sourceTracks }:{}) },
      )
      const primary = sourceSelections ? clone(sourceSelections.clips[0]?.ingest ?? fail('SELECTION_SOURCE_MISMATCH')) : await this.bindings.prepareIngest(primarySource,{ signal,assertCurrent:checkIngestAccess,assertTick:tickIngestAccess,operationId:operationId+':composition-primary',durationSeconds:primaryInfo?.durationSeconds ?? fail('EDIT_COMPOSITION_INVALID'),...(request.sourceTracks?{ sourceTracks:request.sourceTracks }:{}) })
      const clips: MediaComposition['input']['clips'] = []
      for (const clip of request.sourcePlan.clips) {
        const state = await this.store.read(id.ownerKey,id.check)
        const source = await this.source(state,clip.source,id,caps,caller,session.id)
        if(source.kind!=='video')fail('EDIT_COMPOSITION_INVALID')
        const pin = { kind:'video' as const,path:source.path,sha256:source.sha256 }
        const same = canonicalJson(pin)===canonicalJson(primarySource) && canonicalJson(clip.sourceTracks??null)===canonicalJson(
          request.sourceTracks??null)
        const info = same ? primaryInfo : await this.bindings.inspectSource(
          pin,
          { signal,assertCurrent:checkIngestAccess,...(clip.sourceTracks?{ sourceTracks:clip.sourceTracks }:{}) },
        )
        const evidence=sourceSelections?.clips[clips.length]
        if(evidence&&(evidence.source.path!==pin.path||evidence.source.sha256!==pin.sha256))fail('SELECTION_SOURCE_MISMATCH')
        const ingest = evidence ? clone(evidence.ingest) : same ? primary : await this.bindings.prepareIngest(pin,{ signal,assertCurrent:checkIngestAccess,assertTick:tickIngestAccess,operationId:`${operationId}:composition-clip-${String(clips.length)}`,durationSeconds:info?.durationSeconds ?? fail('EDIT_COMPOSITION_INVALID'),...(clip.sourceTracks?{ sourceTracks:clip.sourceTracks }:{}) })
        clips.push(
          { source:pin,ingest,startSeconds:clip.startSeconds,endSeconds:clip.endSeconds,...(clip.atSeconds===undefined?{}:{
            atSeconds:clip.atSeconds }) },
        )
      }
      if(request.sourcePlan.mode==='concat'&&canonicalJson(clips[0]?.source)!==canonicalJson(primarySource))fail('EDIT_COMPOSITION_INVALID')
      selected.composition = await this.bindings.prepareComposition(
        { mode:request.sourcePlan.mode,primary:{ source:primarySource,ingest:primary },clips },
        { signal,assertCurrent:checkIngestAccess,assertTick:tickIngestAccess,operationId:operationId },
      )
      selected.source = {
        ...clone(selected.composition.output),
        ...(selected.source.frameSeconds === undefined ? {} : { frameSeconds:selected.source.frameSeconds }),
      }
    }
    if (selected.composition) await this.bindings.verifyComposition(
      selected.composition,
      { signal,assertCurrent:checkIngestAccess,assertTick:tickIngestAccess },
    )
    if (completedIngest) {
      if (selected.composition || selected.ingest || selected.source.kind !== 'video' || completedIngest.originalSource.path !== selected.source.path
        || completedIngest.originalSource.sha256 !== selected.source.sha256 || !request.targets.some(target=>target.kind==='subtitle'||target.kind==='editing')) fail('SOURCE_CHANGED')
      selected.ingest = completedIngest
    }
    const sourceInspection = selected.ingest ? undefined : await this.bindings.inspectSource(
      selected.source,
      { signal, assertCurrent: checkIngestAccess,
        ...(!selected.composition && request.sourceTracks ? { sourceTracks: request.sourceTracks } : {}) },
    )
    if (selected.source.kind === 'video' && request.targets.some(target => target.kind === 'editing' || target.kind === 'subtitle')) {
      if (selected.ingest) {
        const producer = trusted ? await this.ingestVerificationContext(
          selected.ingest,
          request.task,
          trusted.asr?.operationId ?? operationId,
          id,
          caller,
          signal,
          trusted.historicalProducer,
        ) : undefined
        await this.bindings.verifyIngest(selected.ingest, { signal, assertTick: tickIngestAccess,
          ...(producer?.historicalProducer ? { historicalProducer:producer.historicalProducer } : retry && !migration ? {
            historicalProducer:{ rendererIdentity:retry.selection.rendererIdentity,runtime:retry.selection.runtime },
          } : {}),
          assertCurrent: async () => { await producer?.assertCurrent(); await checkIngestAccess(); await producer?.assertCurrent() } })
        await producer?.assertCurrent()
      }
      else selected.ingest = await this.bindings.prepareIngest({ kind:'video',path:selected.source.path,sha256:selected.source.sha256 }, { signal, assertCurrent: checkIngestAccess, assertTick: tickIngestAccess, durationSeconds: sourceInspection?.durationSeconds ?? fail('EDIT_INGEST_CONTRACT_INVALID'), operationId: selected.composition ? operationId+':composition-output' : operationId, ...(request.writerContinuation?{ renderRequest:clone(request),captured:id.captured,...(caller?{ caller }:{}) }:{}), ...(!selected.composition && request.sourceTracks ? { sourceTracks:request.sourceTracks } : {}) })
      selected.source = {
        ...clone(selected.ingest.workingSource),
        ...(selected.source.frameSeconds === undefined ? {} : { frameSeconds:selected.source.frameSeconds }),
      }
      if(selected.composition&&(selected.ingest.clock.frameCount!==selected.composition.plan.frameCount||Math.abs(selected.ingest.clock.durationSeconds-selected.composition.plan.durationSeconds)>.001))fail('EDIT_COMPOSITION_CLOCK_MISMATCH')
    }
    await checkIngestAccess()
    if (trusted) await trusted.assertCurrent()
    let asr = trusted?.asr ?? (retry?.selectionPlan&&!('basis' in retry.selectionPlan)?retry.attempts.at(-1)?.evidence:undefined), inherited: InheritedAsr | undefined
    const asrHistoryInputs = () => ({
      source: selected.source,
      content: selected.content,
      ...(selected.composition ? { composition: selected.composition } : {}),
      ...(selected.ingest ? { ingest: selected.ingest } : {}),
    })
    if (!trusted && !retry && request.redoOfVersion !== undefined && this.bindings.taskHistory) {
      const history = await this.bindings.taskHistory(request.task, id.captured, caller, request.redoOfVersion, signal, asrHistoryInputs())
      id.check(); signal.throwIfAborted()
      const original = history.frozen?.asr
      if (original && history.frozen?.version === request.redoOfVersion
        && canonicalJson(
          [
            selected.source, selected.content.transcripts ?? null, selected.content.wav ?? null,
            selected.ingest ?? null, selected.composition ?? null,
          ],
        ) === canonicalJson([
          original.source, original.content.transcripts ?? null, original.content.wav ?? null,
          original.ingest ?? null, original.composition ?? null,
        ])) {
        inherited = clone(original); asr = clone(original.evidence)
      }
    }
    const assertInheritance = async (): Promise<void> => {
      if (!inherited || !this.bindings.taskHistory) return
      const current = await this.bindings.taskHistory(request.task, id.captured, caller, request.redoOfVersion, signal, asrHistoryInputs())
      id.check(); signal.throwIfAborted()
      if (current.frozen?.version !== request.redoOfVersion || canonicalJson(current.frozen?.asr ?? null) !== canonicalJson(inherited)) fail('ASR_EVIDENCE_CONFLICT')
    }
    const needsPauseAsr = !!(selected.content.subtitleCues?.length && selected.editing && selected.editing.pause !== 'preserve')
    let pauseAsr = needsPauseAsr ? trusted?.pauseAsr ?? inherited?.pauseAsr : undefined
    if (needsPauseAsr && retry?.selectionPlan) {
      const result = retry.attempts.at(-1)?.result?.content
      if (!result?.transcriptRefs.length || !object(result.wav)) fail('ASR_RESULT_BINDING_MISMATCH')
      pauseAsr = { transcripts:clone(result.transcriptRefs),wav:clone(result.wav) }
    }
    if ((!trusted || needsPauseAsr && !pauseAsr) && !retry?.selectionPlan && selected.source.kind === 'video' && (request.selectionGoal || request.targets.some(target => target.kind === 'subtitle') || selected.editing && selected.editing.pause !== 'preserve')
      && !selected.content.transcripts?.length && !selected.content.wav && (request.selectionGoal
        || !selected.content.subtitleCues?.length || needsPauseAsr && !pauseAsr)) {
      if (!this.bindings.asrRuntime) fail('INSTALLED_ASR_DEPENDENCY_UNBOUND')
      const { ownerEpoch: _ownerEpoch, ...originalRequest } = request
      const selection: AsrSelection = retry && !migration ? retry.selection : { request: clone(originalRequest), selected: clone(selected),
        sourceBinding: retry?.selection.sourceBinding ?? ('sourceId' in renderSource ? { sourceId: renderSource.sourceId } : { sessionId: request.task.sessionId }),
        cwd: session.cwd, rendererIdentity: clone(caps.rendererIdentity), runtime: clone(this.bindings.runtime), asrRuntime: clone(
          this.bindings.asrRuntime) }
      if (canonicalJson(selection.rendererIdentity) !== canonicalJson(caps.rendererIdentity)) fail('RENDERER_CHANGED')
      const prepared = await this.prepareRenderAsr(request, operationId, selection, id, caller, signal, retry, failureObservation)
      if(request.selectionGoal){
        const record=await this.asrRecord({ action:'read',task:request.task,operationId:operationId },id,caller,signal)
        if(!record)fail('SELECTION_PREPARATION_UNAVAILABLE')
        const { context }=await this.selectionEvidence(record,id,caller,signal)
        return { action:'selectionPrepared',selection:context }
      }
      if (needsPauseAsr) pauseAsr = { transcripts:prepared.content.transcripts,wav:prepared.content.wav }
      else selected.content = prepared.content
      asr = prepared.review
    }
    if (inherited?.sourceBinding && 'sourceId' in inherited.sourceBinding) {
      const current = await this.store.read(id.ownerKey, id.check)
      const original = selected.composition?.source ?? selected.ingest?.originalSource ?? selected.source
      const source = await this.authorizedSource(current, inherited.sourceBinding.sourceId, id, caller, session.id, false)
      if (source.path !== original.path || source.sha256 !== original.sha256 || source.kind !== original.kind) fail('SOURCE_CHANGED')
    }
    // A settled legacy retry retains the original ASR selection. Only its new render
    // snapshot makes the old no-normalization behavior explicit for this producer.
    if (retry && selected.editing && !Object.hasOwn(selected.editing.audio, 'loudness')) {
      if (!selected.ingest || !selected.styles.editing || Object.hasOwn(selected.styles.editing.audio, 'loudness')) fail('TASK_BASELINE_MIGRATION_REQUIRED')
      executionAudio(selected.styles)
      selected.editing.audio.loudness = clone(selected.styles.editing.audio.loudness ?? fail('INVALID_STYLE'))
      await checkIngestAccess()
    }
    if(!trusted&&(!retry||request.selectionPlan&&canonicalJson(retry.selection.rendererIdentity)===canonicalJson(caps.rendererIdentity)))
      await this.resolveDefaultFontFallback(request,selected,caps,id,signal)
    const dialoguePlan=projectDialoguePlan(retry?.selectionPlan?.dialogue?retry.selectionPlan:trusted?.dialoguePlan)
    if(dialoguePlan&&canonicalJson(selected.editing?.selection)!==canonicalJson({ mode:'keep-words',ranges:dialoguePlan.ranges }))fail('DIALOGUE_SELECTION_CHANGED')
    const readDisplay = this.bindings.readTaskDisplayInputs
    const activeSubtitleRevision = dialogueRevision ?? trusted?.subtitleRevision
    if(typeof readDisplay!=='function')fail('DISPLAY_INPUT_READER_UNAVAILABLE')
    const displayProducer = selected.ingest ? await this.ingestVerificationContext(
      selected.ingest,
      request.task,
      trusted?.asr?.operationId ?? operationId,
      id,
      caller,
      signal,
      trusted?.historicalProducer,
    ) : undefined
    const displayProof = !trusted?.reusedCovers ? await readDisplay.call(this.bindings, {
      mode: 'final', targets:clone(request.targets), task: request.task, operationId, source: clone(selected.source), content: clone(selected.content),
      ...(dialoguePlan?.dialogue ? { sentenceEnds:dialoguePlan.dialogue.sentences.map(sentence => sentence.lastWordIndex) } : {}),
      ...(selected.ingest ? { ingest:clone(selected.ingest) } : {}),
      ...(activeSubtitleRevision ? {
        subtitleRevision:clone(activeSubtitleRevision),
      } : {}),
    }, id.captured, {
      signal,
      ...displayProducer,
      assertCurrent: async () => {id.check(); await checkIngestAccess(); await displayProducer?.assertCurrent(); id.check()},
    }) : null
    id.check()
    if (displayProof) selected.content = clone(displayProof.content)
    const subtitleDisplay = displayProof?.subtitleDisplay === undefined ? undefined : clone(displayProof.subtitleDisplay)
    if (trusted?.cueEdits?.length && subtitleDisplay?.basis !== 'TRANSCRIPT_WORDS') fail('SUBTITLE_CUE_TIMELINE_INVALID')
    let displayRenderInput: RendererInput | undefined
    const displayContent = canonicalJson(selected.content), displayPayload = canonicalJson(subtitleDisplay ?? null)
    const checkDisplay = () => {
      id.check(); signal.throwIfAborted()
      if (this.bindings.readTaskDisplayInputs !== readDisplay || canonicalJson(selected.content) !== displayContent
        || canonicalJson(subtitleDisplay ?? null) !== displayPayload)
        fail('DISPLAY_INPUT_SOURCE_CHANGED')
      if(displayRenderInput&&(canonicalJson(displayRenderInput.content)!==displayContent||canonicalJson(displayRenderInput.subtitleDisplay??null)!==displayPayload))fail('DISPLAY_INPUT_SOURCE_CHANGED')
      displayProof?.check()
    }
    const assertDisplay = async () => {checkDisplay(); await displayProof?.assertCurrent(); checkDisplay()}
    await assertDisplay()
    if (!trusted?.reusedCovers) validateCoverIntent(selected.content,selected.source,selected.styles,request.targets)
    authority.seal()
    const coverInputs = { ...(trusted?.coverSource ? { coverSource:trusted.coverSource } : {}),
      ...(trusted?.reusedCovers ? { reusedCovers:trusted.reusedCovers } : {}) }
    const originalSourceBinding = trusted?.sourceBinding ?? inherited?.sourceBinding
    const intent = {
      ...coverInputs,
      ...(trusted?.cueEdits?.length ? { cueEdits:clone(trusted.cueEdits) } : {}),
      ...(trusted?.subtitleCoverPins?{
        subtitleCoverPins:trusted.subtitleCoverPins,
      }:{}), ...(selected.composition ? { composition:selected.composition } : {}),
      ...(selected.ingest ? { ingest: selected.ingest } : sourceInspection ? { sourceInspection } : {}),
      task: request.task, targets: request.targets, draftRefs: request.draftRefs ?? [], redoOfVersion: request.redoOfVersion ?? null,
      ...(request.lockedDialogue ? { lockedDialogue: request.lockedDialogue } : {}),
      ...(pauseAsr ? { pauseAsr } : {}),
      ...(request.outputDirectory === undefined ? {} : { outputDirectory: request.outputDirectory }),
      styles: selected.styles, source: selected.source, content: selected.content,
      editing: selected.editing ?? null, ...(clip ? { clip } : {}),
      fonts: selected.fonts, rendererIdentity: caps.rendererIdentity, runtime: this.bindings.runtime,
      subtitleRevision: activeSubtitleRevision ?? null,
      ...(dialoguePlan ? { dialoguePlan } : {}), ...(subtitleDisplay === undefined ? {} : { subtitleDisplay }),
      ...(asr ? { asr } : {}), ...(originalSourceBinding ? { sourceBinding:originalSourceBinding } : {}) }
    const requestDigest = styleSha256(intent)
    let reservation: ExecutionReservation | undefined, outputRoot: string | undefined, version = 0
    const frozenDirectory = intent.outputDirectory ?? join(session.cwd, 'media-output')
    let mediaCommitted = false, mediaCommitAttempted = false, publicationAttempted = false, rendering = false
    let terminalError: unknown
    let renderInput: RendererInput | undefined, renderAccess: (() => Promise<void>) | undefined
    const ingest = async (kind: ExecutionEvent['kind'], payload: ExecutionEvent['payload'], settleStop = false): Promise<void> => {
      if (!reservation || !this.bindings.ingestExecution) return
      const check = settleStop ? ownerCheck : id.check
      check()
      const eventId = styleSha256({ operationId: reservation.operationId, kind, payload })
      await this.bindings.ingestExecution({ eventId, operationId: reservation.operationId, workId: reservation.workId,
        version: reservation.version,
        kind, at: new Date().toISOString(), requestDigest, payload }, id.captured, settleStop ? undefined : signal,
      caller ?? { sessionId: request.task.sessionId }, kind === 'media_completed' ? commitAuthority : undefined)
      check()
    }
    try {
      signal.throwIfAborted()
      if (trusted) await trusted.assertCurrent()
      await assertInheritance()
      await assertDisplay()
      reservation = await this.bindings.reserveExecution({
        task: request.task, operationId: operationId, kind: request.redoOfVersion === undefined ? 'make' : 'repair',
        ...(request.redoOfVersion === undefined ? {} : { baseVersion: request.redoOfVersion }),
        title: selected.content.title || request.task.taskId, requestDigest,
        identities: {
          ...(selected.fontFallbacks ? { fontFallbacks: clone(selected.fontFallbacks) } : {}),
          ...(executionCwd === undefined ? {} : { executionCwd }), rendererIdentity: copyJson(caps.rendererIdentity),
          renderRequestDigest, inputAuthorityRevision: commitAuthority.revision,
          inputUploadBindings: commitAuthority.uploadBindings, inputAuthorityDependencies: commitAuthority.dependencies,
          ...(trusted?.workActionRequest === undefined ? {} : { workActionRequest: clone(trusted.workActionRequest) }) },
        snapshot: copyJson(intent) }, id.captured, caller, signal, trusted?.authoredCueRevision); id.check(); checkDisplay()
      if (trusted) await trusted.assertCurrent()
      await assertInheritance()
      if (reservation.replayed) {
        const previous = await this.bindings.lookupExecution?.(
          { task: request.task, operationId: operationId, renderRequestDigest },
          id.captured,
          caller,
          signal,
        )
        if (!previous || typeof previous.assertCurrent !== 'function' || previous.requestDigest !== requestDigest || previous.reservation.workId !== reservation.workId
          || previous.reservation.version !== reservation.version || previous.reservation.operationId !== reservation.operationId
          || previous.reservation.reservationId !== reservation.reservationId) fail('EXECUTION_BINDING_CHANGED')
        const check = async (): Promise<void> => { await assertInheritance(); await previous.assertCurrent() }
        return await this.recoverPublication(
          request,
          previous.reservation,
          requestDigest,
          asr,
          id,
          caller,
          signal,
          trusted,
          check,
          previous.inputAuthorityRevision,
          previous.inputUploadBindings,
          previous.inputAuthorityDependencies,
        )
      }
      version = reservation.version
      if (!Number.isSafeInteger(version) || version < 1 || reservation.operationId !== operationId) fail('INVALID_RESERVATION')
      await ingest('started', {})
      id.check(); signal.throwIfAborted()
      if (this.owned(id, request.task.sessionId).cwd !== session.cwd) fail('TASK_NOT_OWNED')
      outputRoot = await this.bindings.allocateRun(session.cwd, request.outputDirectory); id.check()
      const runRoot = outputRoot
      const boundReservation = reservation
      // Registration only accepts a run in this reservation's frozen parent.
      if (typeof runRoot !== 'string' || !isAbsolute(runRoot) || resolve(runRoot) !== runRoot
        || runRoot === frozenDirectory || dirname(runRoot) !== frozenDirectory) fail('OUTPUT_DIRECTORY_INVALID')
      const input = await this.store.update(id.ownerKey, id.check, async (current) => {
        const task = trusted ? trustedTaskState(current) : await this.task(current, id, request.task, caller)
        if (trusted) await trusted.assertCurrent()
        for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id)
        if (!reservation) version = (task.versions.at(-1)?.version ?? 0) + 1
        if (task.versions.some(entry => entry.version === version)) fail('EXECUTION_ALREADY_RESERVED')
        const linkage = reservation ? {
          workId: reservation.workId,
          displayId: reservation.displayId,
          operationId: reservation.operationId,
          reservationId: reservation.reservationId,
        } : {}
        const sourceBinding = originalSourceBinding ?? retry?.selection.sourceBinding ?? ('sourceId' in renderSource ? { sourceId: renderSource.sourceId } : { sessionId: (caller?.sessionId ?? fail('SOURCE_NOT_AUTHORIZED')) })
        const snapshot: RenderSnapshot = { ...(trusted?.cueEdits?.length ? { cueEdits:clone(trusted.cueEdits) } : {}), ...(dialoguePlan ? { dialoguePlan:clone(dialoguePlan) } : {}), ...(selected.composition ? { composition:clone(selected.composition) } : {}), ...(selected.ingest ? { ingest: clone(selected.ingest) } : sourceInspection ? { sourceInspection } : {}), ...linkage, sourceBinding, ...(request.outputDirectory === undefined ? {} : { outputDirectory: request.outputDirectory }), id: randomUUID(), sha256: '', ownerKey: id.ownerKey, sessionId: request.task.sessionId, taskId: request.task.taskId, version,
          defaultsRevision: selected.defaultsRevision, draftRefs: clone(request.draftRefs ?? []), styles: selected.styles,
          targets: clone(request.targets), fonts: selected.fonts, rendererIdentity: caps.rendererIdentity }
        const { sha256: _sha256, ...unsigned } = snapshot; snapshot.sha256 = styleSha256(unsigned)
        const renderRevision = dialogueRevision ?? trusted?.subtitleRevision
        const input: RendererInput = { ...coverInputs, schemaVersion: 1, mode: 'final', snapshot, source: selected.source, content: selected.content, ...(subtitleDisplay === undefined ? {} : { subtitleDisplay:clone(subtitleDisplay) }), outputRoot: runRoot, runtime: clone(this.bindings.runtime), ...(clip ? { clip } : {}), ...(selected.editing ? { editing: selected.editing } : {}), ...(renderRevision ? { subtitleRevision: clone(renderRevision) } : {}) }
        if (request.lockedDialogue) input.lockedDialogue = clone(request.lockedDialogue)
        if (pauseAsr) input.pauseAsr = clone(pauseAsr)
        renderInput = input; displayRenderInput = input; checkDisplay()
        await this.store.writeSnapshot(id.ownerKey, id.check, snapshot.id, snapshot)
        await writeFile(join(runRoot, 'snapshot.json'), canonicalJson(snapshot), { flag: 'wx', mode: 0o600 })
        return input
      })
      let requestSha256: string | undefined
      await this.bindings.prepareExecution(input, { signal }); id.check(); signal.throwIfAborted()
      const checkAccess = trusted || inherited ? async (verifyBytes = true): Promise<void> => {
        if (trusted) await trusted.assertCurrent(verifyBytes)
        await assertInheritance()
        if (!input.subtitleRevision || input.editing) await this.inputAccess(input, id, trusted ? undefined : caller, true, verifyBytes)
        if (caller) {
          const current = await this.store.readAuthority(id.ownerKey, id.check)
          for (const ref of input.snapshot.draftRefs) if (!current.draftGrants?.[caller.sessionId]?.includes(ref.draftId)) fail('DRAFT_NOT_OWNED')
        }
        if (trusted) await trusted.assertCurrent(verifyBytes)
        await assertInheritance()
      } : undefined
      renderInput = input; renderAccess = checkAccess
      signal.throwIfAborted()
      rendering = true
      let writerResultObserved = false
      const onWriterResult = (): void => {
        if (writerResultObserved) return
        id.check(); signal.throwIfAborted()
        writerResultObserved = true
        if (renderProgress.hasSubscribers) renderProgress.publish({ task: request.task, epoch: id.ownerEpoch, operation: operationId, phase: 'VERIFYING_OUTPUT' })
      }
      const result = await this.bindings.render(input, { signal, requestDigest, onWriterResult,
        assertCurrent:async()=>{checkDisplay();if(checkAccess)await checkAccess(false);else await this.inputAccess(input,id,caller,
          true,false);checkDisplay()},
        // All source/music/grant hashing finishes before the Host measures the saved execution remainder.
        beforeFreeze: async () => { await assertDisplay(); await this.verifyInput(
          input,
          id,
          caller,
          checkAccess,
          signal,
          trusted?.asr?.operationId,
          trusted?.historicalProducer,
        ); await assertDisplay() },
        freeze: async () => {
          await assertDisplay()
          if (requestSha256 !== undefined) fail('EXECUTION_ALREADY_RESERVED')
          id.check(); signal.throwIfAborted()
          const digest = this.bindings.requestSha256(input)
          requestSha256 = digest
          await this.store.update(id.ownerKey, id.check, async (current) => {
            const task = current.tasks[taskKey(request.task)]
            if (!task) fail('TASK_NOT_OWNED')
            await this.task(current, id, request.task, caller)
            if (this.owned(id, request.task.sessionId).cwd !== session.cwd) fail('TASK_NOT_OWNED')
            for (const ref of request.draftRefs ?? []) this.draft(current, ref, caller, id)
            if (task.versions.some(entry => entry.version === version)) fail('EXECUTION_ALREADY_RESERVED')
            await writeFile(join(runRoot, 'host-request.json'), canonicalJson(input), { flag: 'wx', mode: 0o600 }); id.check(); signal.throwIfAborted()
            const linkage = {
              workId: boundReservation.workId,
              displayId: boundReservation.displayId,
              operationId: boundReservation.operationId,
              reservationId: boundReservation.reservationId,
            }
            task.versions.push({ ...linkage, requestDigest, inputAuthorityRevision: commitAuthority.revision, inputUploadBindings: commitAuthority.uploadBindings, inputAuthorityDependencies: commitAuthority.dependencies, version, snapshotId: input.snapshot.id, snapshotSha256: input.snapshot.sha256, requestSha256: digest, outputRoot: runRoot, status: 'FROZEN' })
            task.versions.sort((a, b) => a.version - b.version)
          }); id.check(); signal.throwIfAborted()
          if (renderProgress.hasSubscribers) renderProgress.publish({ task: request.task, epoch: id.ownerEpoch, operation: operationId, phase: 'RENDERING' })
        },
      }); publicationAttempted = true; rendering = false; id.check(); signal.throwIfAborted()
      if (requestSha256 === undefined) fail('INVALID_RENDER_EXECUTION')
      onWriterResult()
      const { receipt, manifest: manifestBytes } = await this.publicationReceipt(
        request,
        reservation,
        input,
        result,
        requestDigest,
        asr,
        id,
        caller,
        checkAccess,
        trusted,
      )
      if (checkAccess) await checkAccess(); else await this.inputAccess(input, id, caller)
      if(!this.bindings.finalizeArtifactPublication)fail('ARTIFACT_PUBLICATION_REQUIRED')
      const artifactPublication=await this.bindings.finalizeArtifactPublication(
        input,
        { receipt,manifest:manifestBytes,signal,assertCurrent:async()=>{id.check();signal.throwIfAborted()
          if(checkAccess)await checkAccess();else await this.inputAccess(input,id,caller)} },
      )
      const completedPayload = { receipt: boundedJson(receipt), artifactPublication }
      mediaCommitAttempted = true
      await ingest('media_completed', completedPayload); mediaCommitted = true
      await this.store.update(id.ownerKey, id.check, (current) => { const entry = current.tasks[taskKey(request.task)]?.versions.find(entry => entry.version === version); if (!entry) fail('TASK_VERSION_NOT_FOUND'); entry.status = 'RENDERED'; entry.receipt = receipt })
      return { action: 'render', render: receipt }
    } catch (error) {
      terminalError = error
      const publicFailure = safeError(error)
      const stopped = !mediaCommitAttempted && publicFailure.code !== 'RENDER_COMMIT_UNKNOWN' &&
        (publicFailure.code === 'RENDER_CANCELLED' || signal.aborted && error === signal.reason)
      if (stopped && version && reservation && !reservation.replayed) {
        ownerCheck()
        const stoppedReservation = reservation
        const payload: ExecutionEvent['payload'] = { code: 'RENDER_CANCELLED' }
        if (renderInput && this.bindings.retainStoppedRender) try {
          const evidence = await this.bindings.retainStoppedRender(renderInput, id.captured)
          const mediaFailure = await this.mediaFailure(
            evidence, renderInput, { ...id, check: ownerCheck }, caller, undefined, trusted?.asr?.operationId, trusted?.historicalProducer,
          )
          if (object(mediaFailure)) payload.mediaFailure = boundedJson(mediaFailure)
        } catch { ownerCheck() }
        // Record only terminal failure, under the same member, session and reservation, after cancellation.
        await ingest('failed', payload, true)
        await this.store.update(id.ownerKey, ownerCheck, (current) => {
          const entry = current.tasks[taskKey(request.task)]?.versions.find(item=>item.version===version)
          if (entry?.operationId===stoppedReservation.operationId && entry.reservationId===stoppedReservation.reservationId && entry.status!=='RENDERED') entry.status='FAILED'
        })
        fail('RENDER_CANCELLED')
      }
      // A failed acknowledgement does not establish that the ledger write failed.
      if (!mediaCommitted && (mediaCommitAttempted || publicationAttempted || error instanceof Error && error.message === 'RENDER_COMMIT_UNKNOWN')) fail('RENDER_COMMIT_UNKNOWN')
      if (!reservation?.replayed && !mediaCommitted) {
        if (version) await this.store.update(id.ownerKey, id.check, (current) => { const entry = current.tasks[taskKey(request.task)]?.versions.find(entry => entry.version === version); if (entry) entry.status = 'FAILED' }).catch(() => {})
        const details = rendering ? durationFailure(error, selected.editing) : undefined
        let payload: ExecutionEvent['payload'] = details ? { code: 'DURATION_UNACHIEVABLE', details: { ...details }, adviceCode: 'REVIEW_DURATION_RANGE' } : { code: 'RENDER_FAILED' }
        if (rendering && renderInput) try {
          const mediaFailure = await this.mediaFailure(
            error, renderInput, id, caller, renderAccess, trusted?.asr?.operationId, trusted?.historicalProducer,
          )
          if (object(mediaFailure) && object(mediaFailure.failure) && typeof mediaFailure.failure.code === 'string') {
            payload = { ...payload, code: mediaFailure.failure.code, mediaFailure: boundedJson(mediaFailure) }
            boundedJson(payload)
          }
        } catch (_invalidEvidence) { payload = details ? { code: 'DURATION_UNACHIEVABLE', details: { ...details }, adviceCode: 'REVIEW_DURATION_RANGE' } : { code: 'RENDER_FAILED' } }
        if (['EDIT_DISK_SPACE_LOW','RENDER_TIMEOUT'].includes(publicFailure.code) && publicFailure.details
          && (!payload.mediaFailure || payload.code === publicFailure.code))
          payload = { ...payload,code:publicFailure.code,details:{ ...publicFailure.details } }
        await ingest('failed', payload).catch(() => {})
      }
      throw error
    } finally {
      if (renderInput) this.bindings.releaseExecution(renderInput)
      if (outputRoot) try { await this.bindings.finishRun(session.cwd, outputRoot) }
      catch (cleanupError) {
        if (terminalError instanceof Error) Object.assign(terminalError, { cleanupFailure: cleanupError instanceof Error ? cleanupError.message : 'CLEANUP_FAILED' })
        else if (terminalError === undefined) throw cleanupError
      }
    }
  }
}
