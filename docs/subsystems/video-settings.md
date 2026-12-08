# Video Production Settings

English | [中文](video-settings.zh.md)

The video settings subsystem owns member-scoped preferences, preparation records, local render inputs, run reports, and work versions. Host adapters retain current-member authority, source authorization, upload binding, and artifact publication. Remote methods carry explicit data-transfer objects rather than these private capabilities.

## Requests and verified results

`VideoSettingsRequest` and `VideoWorksRequest` select explicit operations. `VideoSettingsResponse` and `VideoWorksResponse` preserve the distinction between accepted work, rejected input, and unverified completion. Generation preparation and local rendering use separate requests; neither an inspection nor a saved preference triggers paid generation or publication.

`RendererInput` retains verified sources, styles, font pins, and runtime identity. `RenderReceipt` and its execution reservation bind an observed result to the original inputs. `RunReportEnvelope` retains stage evidence without turning a partial result into a completed work.

For generation postprocessing, `lockedDialogue` is a Host-pinned `locked-dialogue.v2.json`, not a model-supplied replacement script. The local renderer preserves raw ASR evidence and marks only appended cues and segments as `SCRIPT_INFERRED`. `subtitle-coverage-report.v1.json` records pre-render and post-render speech-region coverage, subtitle sources and inferred-subtitle notices; its post-render video hash binds the report to the actual output.

The Host uses `AuthoredCueRevisionProof` to bind a verified authored subtitle revision to the parent reservation, the original action, and the computed cues. The work ledger verifies the binding before it reserves a version. This proof stays within the Host.

## Shared codecs

The generated Host and Client work methods import the same source-owned Zod codecs from `packages/settings/video-settings/src/remote-codecs.ts`. These codecs validate nested work actions, subtitles, platform targets, and their cross-field constraints; they do not replace the engine's current-member and source authorization checks.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxvideosettings--videosettingsservice"></a>

### `ctx.videoSettings` — `VideoSettingsService`

A single member-bound implementation backs settings UI and existing conversations.

```ts cordis-catalog
/**
* Queue capture retains the current member and settings revision; never Remote-configurable.
Execute this operation through the member-owned video settings engine.
* @param args - forwarded method arguments
* @returns - ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>
*/
captureGenerationQueuePolicy(...args: Parameters<VideoSettingsEngine['captureGenerationQueuePolicy']>): ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>

/**
* Fresh current-member queue preference; private Host method, never a Remote endpoint.
Execute this operation through the member-owned video settings engine.
* @returns - ReturnType<VideoSettingsEngine['readGenerationConcurrency']>
*/
readGenerationConcurrency(): ReturnType<VideoSettingsEngine['readGenerationConcurrency']>

/**
* Host-only current-member draft impact; no Remote method.
Execute this operation through the member-owned video settings engine.
* @param configId - generation-plan configuration identity
* @param captured - captured owner and current authority
* @returns - ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>
*/
readGenerationPlanImpact(configId: string, captured: { accountOwner: unknown; assertCurrent(): void }): ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>

/**
* Execute one current-member operation through the generated Remote namespace.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param signal - caller cancellation for this operation
* @returns - Promise<VideoSettingsResponse>
* @typertProjectResult
*/
@Remote call(request: VideoSettingsRequest, signal: AbortSignal): Promise<VideoSettingsResponse>

/**
* Exact owned journal projection; no model-tool registration or task activation.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param signal - caller cancellation for this operation
* @returns - Promise<RunReportEnvelope[]>
*/
@Remote readRunReport(request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>

/**
* Trusted UI endpoint; intentionally absent from model tools.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param signal - caller cancellation for this operation
* @returns - Promise<RunReportStopResult>
*/
@Remote stopRunReport(request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>

/**
* Fixed UI action; never a model tool.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param signal - caller cancellation for this operation
* @returns - Promise<RunReportRegenerateResult>
*/
@Remote regenerateRunReport(request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>

/**
* Explicit UI-only account read; no model tool and no automatic subscription.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param signal - caller cancellation for this operation
* @returns - Promise<JsonValue>
*/
@Remote readRunReportAccount(request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>

/**
* Private Host completion retains the original session and live work authority.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param caller - originating session or call identity
* @param control - cancellation and current-owner checks
* @returns - Promise<VideoSettingsResponse>
*/
async renderGenerationPostprocess(request: Extract<VideoSettingsRequest, { action: 'render' }>, caller: { sessionId: string }, control: { signal?: AbortSignal; assertCurrent(): Promise<void>; restoreCoverFrameAdmission?: true }): Promise<VideoSettingsResponse>

/**
* Existing Ark tool only: its real execution supplies the human source and call identity.
Execute this operation through the member-owned video settings engine.
* @param args - forwarded method arguments
* @param exec - actual tool execution context
* @param control - cancellation and current-owner checks
* @returns - Promise<JsonValue>
*/
prepareGeneration(args: Omit<GenerationPreparationRequest, 'task' | 'operationId'> | Omit<NamedGenerationPreparation, 'task' | 'operationId'>, exec: ToolExecution, control: { readHuman: () => unknown; rightsRoot?: string }): Promise<JsonValue>

/**
* Work service supplies the stored version and its live grant lease.
Execute this operation through the member-owned video settings engine.
* @param request - exact operation request
* @param bound - exact work and execution binding
* @param caller - originating session or call identity
* @param control - cancellation and current-owner checks
* @returns - Promise<RenderReceipt>
*/
repairWork(request: Extract<VideoWorkActionRequest, { action: 'repair' | 'reviseSubtitle' }>, bound: BoundVideoExecution, caller: { sessionId: string } | undefined, control: { signal?: AbortSignal; assertCurrent(): Promise<void>; readBase?(version: number): Promise<BoundVideoExecution> }): Promise<RenderReceipt>

/**
* Safe word indices are read from the same stored inputs used by subtitle revision.
Execute this operation through the member-owned video settings engine.
* @param bound - exact work and execution binding
* @param caller - originating session or call identity
* @param control - cancellation and current-owner checks
* @returns - Promise<{ sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[] }>
*/
proofreadWork(bound: BoundVideoExecution, caller: { sessionId: string } | undefined, control: { signal?: AbortSignal; assertCurrent(): Promise<void> }): Promise<{ sourceSha256: string; transcriptSha256s: string[]; words: WorkWord[] }>

/**
* Host-only word-level read projection for a version sealed as authored whole sentences; deliberately
* not a Remote method and never a model tool. The engine keeps the caller, assertCurrent,
* readBase/readSourceSession and current-member checks, so this forwards the exact call shape the
* Host adapter uses without widening any authority.
Execute this operation through the member-owned video settings engine.
* @param args - forwarded method arguments
* @returns - ReturnType<VideoSettingsEngine['authoredCueTimeline']>
*/
authoredCueTimeline(...args: Parameters<VideoSettingsEngine['authoredCueTimeline']>): ReturnType<VideoSettingsEngine['authoredCueTimeline']>

/**
* Host-only exact working-source authority; deliberately not a Remote method.
Execute this operation through the member-owned video settings engine.
* @param args - forwarded method arguments
* @returns - ReturnType<VideoSettingsEngine['assertReportSource']>
*/
assertReportSource(...args: Parameters<VideoSettingsEngine['assertReportSource']>): ReturnType<VideoSettingsEngine['assertReportSource']>

/**
 * Library and conversation consumers share the same ledger and authority checks.
 * Execute this operation through the member-owned video settings engine.
 * @param request - exact operation request
 * @param signal - caller cancellation for this operation
 * @returns - Promise<VideoWorksResponse>
 * @typertCodec request ./remote-codecs#videoWorksRequest
 * @typertCodec result ./remote-codecs#videoWorksResult
 */
@Remote works(request: VideoWorksRequest, signal: AbortSignal): Promise<VideoWorksResponse>
```

Types: [ToolExecution](tools.md)

Source: [`packages/settings/video-settings/src/index.ts`](../../packages/settings/video-settings/src/index.ts)

<a id="ctxvideosettingsbindings--videosettingsbindings"></a>

### `ctx.videoSettingsBindings` — `VideoSettingsBindings`

App-owned adapters use the existing membership, upload, renderer and Host-run owners.

```ts cordis-catalog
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

/**
* Host adapter for asrPreparation.
* @param input - exact adapter input
* @param captured - captured owner and current authority
* @param caller - originating session or call identity
* @param signal - caller cancellation for this operation
* @returns - Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>
*/
asrPreparation?( input: JsonValue, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal ): Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>

/**
* Host adapter for prepareSelectionFrames.
* @param input - exact adapter input
* @param options - operation options
* @returns - Promise<SelectionFrameEvidence>
*/
prepareSelectionFrames?( input: { task: TaskRef; operationId: string; attemptId: string; selection: AsrSelection; timestamps: number[] }, options: AsrControl & { assertFrameCommit(record: AsrPreparationRecord): Promise<void> } ): Promise<SelectionFrameEvidence>

/**
* Host adapter for prepareAsr.
* @param input - exact adapter input
* @param options - operation options
* @returns - Promise<AsrResult>
*/
prepareAsr?( input: { task: TaskRef; operationId: string; attemptId: string; selection: AsrSelection; processing?: AsrProcessing }, options: AsrControl ): Promise<AsrResult>

/**
* Host adapter for recoverAsr.
* @param record - exact operation input
* @param options - operation options
* @returns - Promise<AsrResult>
*/
recoverAsr?( record: AsrPreparationRecord, options: AsrControl & { failureOnly?: boolean; sealedSelectionRead?: boolean } ): Promise<AsrResult>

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
mediaReadiness?(captured: CapturedOwner, control: { signal: AbortSignal; assertCurrent(): void; directories: { materials: string | null; output: string | null } }): Promise<MediaReadiness>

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
prepareGeneration?( plan: GenerationPlan, input: GenerationPreparationRequest, reservation: ExecutionReservation, options: { captured: CapturedOwner; signal?: AbortSignal; readHuman: () => unknown; sourceFiles: { basePrompt: SourceFile; dialogue?: SourceFile; rights?: SourceFile }; referenceBindings?: { sourceId:string;kind:string;path:string;sha256?:string;role?:string }[] } ): Promise<GenerationPreparationResult>

/**
* Host adapter for resolveGenerationSelection.
* @param selection - exact operation input
* @param options - operation options
* @returns - Promise<{ plan: GenerationPlan; check(): void; assertCurrent(): Promise<void> }>
*/
resolveGenerationSelection?(selection: NamedGenerationPreparation['selection'], options: { captured: CapturedOwner; sessionId: string; signal: AbortSignal; defaults: GenerationPlan; readHuman: () => unknown }): Promise<{ plan: GenerationPlan; check(): void; assertCurrent(): Promise<void> }>

/**
* Host adapter for reserveExecution.
* @param input - exact adapter input
* @param captured - captured owner and current authority
* @param caller - originating session or call identity
* @param signal - caller cancellation for this operation
* @param authoredCueRevision - Host-only proof of a checked authored cue revision
* @returns - Promise<ExecutionReservation>
*/
reserveExecution?( input: ExecutionReservationInput, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal, authoredCueRevision?: AuthoredCueRevisionProof, ): Promise<ExecutionReservation>

/**
* Host adapter for lookupExecution.
* @param input - exact adapter input
* @param captured - captured owner and current authority
* @param caller - originating session or call identity
* @param signal - caller cancellation for this operation
* @returns - Matching reservation, request and authority to recheck it, or undefined if it was not reserved.
*/
lookupExecution?( input: { task: TaskRef; operationId: string; renderRequestDigest: string }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal ): Promise<{ reservation: ExecutionReservation; requestDigest: string; snapshot: JsonValue; inputAuthorityRevision?: number; inputUploadBindings?: JsonValue; inputAuthorityDependencies?: JsonValue; assertCurrent(): Promise<void> } | undefined>

/**
 * Resolve the existing member work operation for a read-only status response.
 * @param input - Task and existing operation to look up.
 * @param captured - Member who issued the request.
 * @param caller - Originating Session when available.
 * @param signal - Optional cancellation of this read.
 * @returns The original operation or null when no matching operation is available.
 */
readRenderOperation?( input: { task: TaskRef; operationId: string }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal, ): Promise<OriginalRenderOperation | null>

/**
* Host adapter for ingestExecution.
* @param event - Remote event name
* @param captured - captured owner and current authority
* @param signal - caller cancellation for this operation
* @param caller - originating session or call identity
* @param commitAuthority - exact operation input
* @returns - the exact owner’s result after settlement
*/
ingestExecution?( event: ExecutionEvent, captured: CapturedOwner, signal?: AbortSignal, caller?: Caller, commitAuthority?: { revision: number; uploadBindings: JsonValue; dependencies: JsonValue; check(): void } ): Promise<unknown>

/**
* Host adapter for inspectPlan.
* @param plan - exact operation input
* @param options - operation options
* @returns - Promise<PlanInspection>
*/
inspectPlan?( plan: GenerationPlan, options: { captured: CapturedOwner; draftId: string; sessionId?: string; signal?: AbortSignal } ): Promise<PlanInspection>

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
verifyComposition( input: MediaComposition, options: { signal: AbortSignal; assertCurrent(): Promise<void>; assertTick?(): Promise<void> } ): Promise<void>

/**
 * Read the verified ingest from a completed generation for this render.
 * @param request - Render request carrying the original source.
 * @param options - Member, Session, cancellation and current-authority checks.
 * @returns The recorded media ingest for the original source.
 */
readCompletedGenerationIngest?( request: RenderRequest, options: { captured: CapturedOwner; caller?: Caller; signal: AbortSignal; assertCurrent(): void | Promise<void> } ): Promise<MediaIngest>

/**
 * Check whether the local render writer can accept this operation.
 * @param request - Render operation and its frozen inputs.
 * @param options - Member, Session, cancellation and current-authority checks.
 * @returns Resolves after the Host admits the writer.
 */
checkRenderAdmission?( request: RenderRequest, options: { captured: CapturedOwner; caller?: Caller; signal: AbortSignal; assertCurrent(): void | Promise<void> } ): Promise<void>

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
render( input: RendererInput, options: { signal: AbortSignal; beforeFreeze(): Promise<void>; freeze(): Promise<void>; requestDigest?: string; onWriterResult?(): void; assertCurrent?(): Promise<void> } ): Promise<RendererResult>

/**
* Host adapter for finalizeArtifactPublication.
* @param input - exact adapter input
* @param options - operation options
* @returns - Promise<JsonValue>
*/
finalizeArtifactPublication?( input: RendererInput, options: { receipt: RenderReceipt; manifest: string; signal: AbortSignal; assertCurrent(): Promise<void> } ): Promise<JsonValue>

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
```

Source: [`packages/settings/video-settings/src/engine.ts`](../../packages/settings/video-settings/src/engine.ts)

<a id="runreport-events"></a>

### `runReport/*` events

<a id="runreportupdated--emit"></a>

#### `runReport/updated` — emit

A run report advanced its revision; listeners may reread that exact report.

```ts cordis-catalog
/**
 * A run report advanced its revision; listeners may reread that exact report.
 * @mode emit
 * @param event - report identity and new revision.
 */
'runReport/updated'(event: { sessionId: SessionId; runId: string; revision: number }): void
```

Types: [SessionId](core.md)

Source: [`packages/api/remotes/src/remote-events.ts`](../../packages/api/remotes/src/remote-events.ts)
<!-- END GENERATED cordis-surface -->
