import { VideoSettingsStore } from './store.ts';
import type { RunReportSelector, RunReportEnvelope, RunReportStopRequest, RunReportStopResult, RunReportAccountRequest, RunReportRegenerateRequest, RunReportRegenerateResult } from './types.ts';
import type { MediaReadiness, SemanticSelectionPlan, SelectionFrameEvidence, GenerationReadiness, MediaComposition, MediaIngest, AsrReviewEvidence, AsrPreparationView, AsrDiagnostic } from './types.ts';
import type { RendererEditing, GenerationPlan, PlanInspection, ExecutionReservationInput, ExecutionReservation, ExecutionEvent, GenerationPreparationRequest, JsonValue, VideoWorkActionRequest, WorkWord, VideoWorksRequest, VideoWorksResponse, Content, FontPin, RenderReceipt, RenderSnapshot, RendererCapabilities, RendererInput, RendererResult, SourceFile, Styles, Target, TaskRef, VideoSettingsContext, VideoSettingsRequest, VideoSettingsResponse } from './types.ts';
export interface CapturedOwner {
    accountOwner: {
        platformOrigin: string;
        memberId: string;
    };
    generation: string;
    ownerEpoch?: string;
    assertCurrent(): void;
}
export interface OwnedSession {
    id: string;
    cwd: string;
    accountOwner: CapturedOwner['accountOwner'];
    currentTask: TaskRef | null;
    /** Host-only alternative when the newest delivery is a proven default-session failure. */
    currentTaskFallback?: TaskRef | null;
}
type RenderRequest = Extract<VideoSettingsRequest, {
    action: 'render';
}>;
interface RenderSelection {
    styles: Styles;
    fonts: FontPin[];
    composition?: MediaComposition;
    ingest?: MediaIngest;
    source: RendererInput['source'];
    content: RendererInput['content'];
    editing?: RendererEditing;
    defaultsRevision: string;
    fontFallbacks?: {
        originalFontId: string;
        replacementFontId: string;
        reason: 'MISSING_GLYPHS';
        sha256: string;
    }[];
}
/** Host configuration pins, never accepted from a tool or Remote request. */
export interface AsrRuntime {
    runtimeManifest: SourceFile;
    worker: SourceFile;
    producer: SourceFile;
}
/** Verified old attempt pins. Recovery never executes the old producer. */
export interface AsrReprocessParent {
    attemptId: string;
    request: SourceFile;
    process: SourceFile;
    failure: SourceFile;
    rawResult: SourceFile;
    runtimeManifest: SourceFile;
    worker: SourceFile;
    producer: SourceFile;
    model: JsonValue;
}
export interface AsrProcessing {
    kind: 'raw-reprocess';
    parentAttemptId: string;
    processingRevision: string;
    runtime: AsrRuntime;
    parent: AsrReprocessParent;
}
/** Immutable inputs claimed before analysis; retry uses these same inputs. */
export interface AsrSelection {
    request: Omit<RenderRequest, 'ownerEpoch'>;
    selected: RenderSelection;
    sourceBinding: RenderSnapshot['sourceBinding'];
    cwd: string;
    rendererIdentity: RendererCapabilities['rendererIdentity'];
    runtime: RendererInput['runtime'];
    asrRuntime: AsrRuntime;
}
/** Controlled adapter result, with original on-disk evidence retained by the ledger. */
export interface AsrResult {
    processSettled?: boolean;
    binding?: {
        ownerKey: string;
        sessionId: string;
        taskId: string;
        operationId: string;
    };
    inference?: boolean;
    status: 'TRANSCRIBED_NOT_QC' | 'FAILED' | 'UNKNOWN';
    code?: string;
    semanticQC?: 'UNVERIFIED';
    warnings?: JsonValue[];
    emptyResult?: boolean;
    content?: {
        transcriptRefs: SourceFile[];
        wav: SourceFile;
    };
    request?: SourceFile;
    analysisFailure?: SourceFile;
    recognition?: JsonValue;
    reprocess?: AsrReprocessParent;
    reusedInference?: boolean;
    parentAttemptId?: string;
    processingRevision?: string;
    recoveryReason?: string;
    diagnostic?: AsrDiagnostic;
    normalizationRevision?: string;
}
interface AsrAttempt {
    writer?: {
        pid: number;
        instanceId: string;
    };
    processing?: AsrProcessing;
    attemptId: string;
    status: AsrPreparationView['status'];
    stage: AsrPreparationView['stage'];
    errorCode: string | null;
    analysisRun?: JsonValue;
    analysis?: JsonValue;
    parameters?: JsonValue;
    result?: AsrResult;
    evidence?: AsrReviewEvidence;
    hostAdopted: boolean;
    frameEvidence?: SelectionFrameEvidence;
}
/** Internal member-ledger record; read projections omit its private file bindings. */
export interface AsrPreparationRecord {
    ownerKey: string;
    task: TaskRef;
    cwd: string;
    operationId: string;
    intentDigest: string;
    selection: AsrSelection;
    selectionPlan?: SemanticSelectionPlan;
    /** Read-only projection of verified predecessor records; never persisted as a new attempt. */
    recoveryHistory?: AsrPreparationView['attempts'];
    migrationFrom?: {
        operationId: string;
        attemptId: string;
        intentDigest: string;
        failureObservation: AsrFailureObservation;
    };
    migratedTo?: string;
    currentAttemptId: string;
    attempts: AsrAttempt[];
    cancelled: boolean;
    render: {
        workId: string;
        version: number;
        reservationId: string;
    } | null;
}
type AsrControl = {
    captured: CapturedOwner;
    caller?: Caller | undefined;
    signal: AbortSignal;
    assertCurrent(): Promise<void>;
};
interface AsrFailureObservation {
    result: AsrResult;
    writer: {
        pid: number;
        instanceId: string;
    };
    writerQuiescent: true;
}
/** Host-verified adoption for the exact files supplied to an explicit version redo. */
interface InheritedAsr {
    composition?: MediaComposition;
    ingest?: MediaIngest;
    evidence: AsrReviewEvidence;
    source: RendererInput['source'];
    content: RendererInput['content'];
    sourceBinding: RenderSnapshot['sourceBinding'];
}
/** Private Host adapter envelope. Never returned by a tool or Remote method. */
interface GenerationPreparationResult {
    preparation: JsonValue;
    preparationBinding: {
        providerBinding: JsonValue;
        roleBindings: JsonValue[];
    };
}
export type NamedGenerationPreparation = Omit<GenerationPreparationRequest, 'settingsDraft'> & {
    selection: {
        characterNames?: string[];
        durationSeconds?: number;
        model?: string;
        resolution?: string;
        ratio?: string;
        generateAudio?: boolean;
        presentation?: GenerationPlan['presentation'];
        taskType?: GenerationPlan['taskType'];
        format?: GenerationPlan['format'];
        watermark?: boolean;
        returnLastFrame?: boolean;
        references?: GenerationPlan['references'];
    };
};
/** App-owned adapters use the existing membership, upload, renderer and Host-run owners. */
export interface VideoSettingsBindings {
    stopRunReport?(request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>;
    regenerateRunReport?(request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>;
    readRunReportAccount?(request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>;
    readRunReport?(request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>;
    root: string;
    asrRuntime?: AsrRuntime;
    asrPreparation?(input: JsonValue, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<AsrPreparationRecord | AsrPreparationRecord[] | null>;
    prepareSelectionFrames?(input: {
        task: TaskRef;
        operationId: string;
        attemptId: string;
        selection: AsrSelection;
        timestamps: number[];
    }, options: AsrControl & {
        assertFrameCommit(record: AsrPreparationRecord): Promise<void>;
    }): Promise<SelectionFrameEvidence>;
    prepareAsr?(input: {
        task: TaskRef;
        operationId: string;
        attemptId: string;
        selection: AsrSelection;
        processing?: AsrProcessing;
    }, options: AsrControl): Promise<AsrResult>;
    recoverAsr?(record: AsrPreparationRecord, options: AsrControl & {
        failureOnly?: boolean;
    }): Promise<AsrResult>;
    cancelAsr?(input: {
        task: TaskRef;
        operationId: string;
        attemptId: string;
    }, captured: CapturedOwner): Promise<void>;
    works?(request: VideoWorksRequest, caller?: {
        sessionId: string;
    }, signal?: AbortSignal): Promise<VideoWorksResponse>;
    generationReadiness?(captured: CapturedOwner, control: {
        signal: AbortSignal;
    }): Promise<GenerationReadiness>;
    /** Explicit setup refresh; the Host owns dependency pins and the attachment storage root. */
    mediaReadiness?(captured: CapturedOwner, control: {
        signal: AbortSignal;
        assertCurrent(): void;
        directories: {
            materials: string | null;
            output: string | null;
        };
    }): Promise<MediaReadiness>;
    captureOwner(): CapturedOwner;
    captureGenerationOwner?(): CapturedOwner;
    /** Host policy for transcript/WAV bytes, separate from trusted runtime/font pins. */
    assertContentReadPath(path: string): void;
    session(id: string, includeTaskContext?: boolean): OwnedSession | undefined;
    resolveUpload(sessionId: string, receiptId: string, verifyBytes?: boolean): Promise<{
        path: string;
        sha256: string;
        kind: 'image' | 'video' | 'audio';
    }>;
    resolveEditedCover?(sessionId: string, receipts: {
        imageReceiptId: string;
        projectReceiptId: string;
    }, expected: import('./types.ts').EditedCoverBinding): Promise<import('./types.ts').EditedCover>;
    captureUploadAuthority?(sessionId: string, receiptId: string, expected?: JsonValue): {
        binding: JsonValue;
        check(): void;
    };
    prepareGeneration?(plan: GenerationPlan, input: GenerationPreparationRequest, reservation: ExecutionReservation, options: {
        captured: CapturedOwner;
        signal?: AbortSignal;
        readHuman: () => unknown;
        sourceFiles: {
            basePrompt: SourceFile;
            dialogue?: SourceFile;
            rights?: SourceFile;
        };
        referenceBindings?: {
            sourceId: string;
            kind: string;
            path: string;
            role?: string;
        }[];
    }): Promise<GenerationPreparationResult>;
    resolveGenerationSelection?(selection: NamedGenerationPreparation['selection'], options: {
        captured: CapturedOwner;
        sessionId: string;
        signal: AbortSignal;
        defaults: GenerationPlan;
        readHuman: () => unknown;
    }): Promise<{
        plan: GenerationPlan;
        check(): void;
        assertCurrent(): Promise<void>;
    }>;
    readTaskDisplayInputs?(input: {
        ingest?: MediaIngest;
        sentenceEnds?: number[];
        mode: 'final' | 'preview';
        targets?: Target[];
        task: TaskRef;
        operationId: string;
        source: RendererInput['source'];
        content: RendererInput['content'];
        subtitleRevision?: RendererInput['subtitleRevision'];
    }, captured: CapturedOwner, options: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<null | {
        content: RendererInput['content'];
        subtitleDisplay?: RendererInput['subtitleDisplay'];
        check(): void;
        assertCurrent(): Promise<void>;
    }>;
    reserveExecution?(input: ExecutionReservationInput, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<ExecutionReservation>;
    lookupExecution?(input: {
        task: TaskRef;
        operationId: string;
        renderRequestDigest: string;
    }, captured: CapturedOwner, caller?: Caller, signal?: AbortSignal): Promise<{
        reservation: ExecutionReservation;
        requestDigest: string;
        snapshot: JsonValue;
        inputAuthorityRevision?: number;
        inputUploadBindings?: JsonValue;
        inputAuthorityDependencies?: JsonValue;
        assertCurrent(): Promise<void>;
    } | undefined>;
    ingestExecution?(event: ExecutionEvent, captured: CapturedOwner, signal?: AbortSignal, caller?: Caller, commitAuthority?: {
        revision: number;
        uploadBindings: JsonValue;
        dependencies: JsonValue;
        check(): void;
    }): Promise<unknown>;
    inspectPlan?(plan: GenerationPlan, options: {
        captured: CapturedOwner;
        draftId: string;
        sessionId?: string;
        signal?: AbortSignal;
    }): Promise<PlanInspection>;
    taskHistory?(task: TaskRef, captured: CapturedOwner, caller?: Caller, version?: number, signal?: AbortSignal, inputs?: Pick<RendererInput, 'source' | 'content'> & {
        composition?: MediaComposition;
        ingest?: MediaIngest;
    }): Promise<{
        exists: boolean;
        canInitializeDefaults?: boolean;
        canAdoptDefaults?: boolean;
        generatedSource?: {
            version: number;
            sha256: string;
        };
        frozen?: {
            styles: Styles;
            revision: string;
            version: number;
            asr?: InheritedAsr;
        };
    }>;
    prepareComposition(input: MediaComposition['input'], options: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        assertTick?(): Promise<void>;
        operationId: string;
    }): Promise<MediaComposition>;
    verifyComposition(input: MediaComposition, options: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        assertTick?(): Promise<void>;
    }): Promise<void>;
    checkRenderAdmission?(request: RenderRequest, options: {
        captured: CapturedOwner;
        caller?: Caller;
        signal: AbortSignal;
        assertCurrent(): void | Promise<void>;
    }): Promise<void>;
    prepareIngest(source: MediaIngest['originalSource'], options: {
        renderRequest?: RenderRequest;
        captured?: CapturedOwner;
        caller?: Caller;
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        assertTick?(): Promise<void>;
        durationSeconds: number;
        operationId: string;
        sourceTracks?: {
            video?: number;
            audio?: number;
        };
    }): Promise<MediaIngest>;
    verifyIngest(ingest: MediaIngest, options: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        assertTick?(): Promise<void>;
        historicalProducer?: {
            rendererIdentity: RendererCapabilities['rendererIdentity'];
            runtime: RendererInput['runtime'];
        };
    }): Promise<void>;
    inspectSource(source: RendererInput['source'], options: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        sourceTracks?: {
            video?: number;
            audio?: number;
        };
    }): Promise<RenderSnapshot['sourceInspection']>;
    capabilities(options?: {
        signal?: AbortSignal;
    }): Promise<RendererCapabilities>;
    fontCatalog?(options: {
        signal: AbortSignal;
    }): Promise<Pick<RendererCapabilities, 'fonts' | 'limits'>>;
    fontCoverage?(fonts: FontPin[], text: string, control: {
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<{
        fontId: string;
        sha256: string;
        faceIndex: number;
        state: 'SUPPORTED' | 'MISSING' | 'UNAVAILABLE';
    }[]>;
    prepareExecution(input: RendererInput, control: {
        signal: AbortSignal;
    }): Promise<void>;
    releaseExecution(input: RendererInput): void;
    render(input: RendererInput, options: {
        signal: AbortSignal;
        beforeFreeze(): Promise<void>;
        freeze(): Promise<void>;
        requestDigest?: string;
        assertCurrent?(): Promise<void>;
    }): Promise<RendererResult>;
    finalizeArtifactPublication?(input: RendererInput, options: {
        receipt: RenderReceipt;
        manifest: string;
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<JsonValue>;
    recoverArtifactPublication?(reservation: ExecutionReservation, options: {
        task: TaskRef;
        cwd: string;
        requestDigest: string;
        captured: CapturedOwner;
        signal: AbortSignal;
        assertCurrent(): Promise<void>;
        prepare(input: RendererInput, result: RendererResult): Promise<{
            receipt: RenderReceipt;
            manifest: string;
        }>;
    }): Promise<{
        receipt: RenderReceipt;
        artifactPublication: JsonValue;
    }>;
    injectContext(sessionId: string, context: VideoSettingsContext | null): Promise<void>;
    requestSha256(input: RendererInput): string;
    runtime: RendererInput['runtime'];
    allocateRun(cwd: string, outputDirectory?: string): Promise<string>;
    finishRun(cwd: string, outputRoot: string): Promise<void>;
}
type Caller = {
    sessionId: string;
    callId?: string;
    tool?: {
        name: string;
        args: unknown;
    };
};
export interface BoundVideoExecution {
    task: TaskRef;
    cwd: string;
    receipt: RenderReceipt | null;
    reservation: ExecutionReservation;
    artifacts: {
        path: string;
        sha256: string;
        kind: string;
    }[];
    requestDigest: string;
    snapshot?: unknown;
    preparationBinding?: JsonValue | null;
}
type WorkControl = {
    signal?: AbortSignal;
    assertCurrent(): Promise<void>;
};
type WorkReadControl = WorkControl & {
    readSourceSession?(): OwnedSession;
};
type WorkProofread = {
    sourceSha256: string;
    transcriptSha256s: string[];
    words: WorkWord[];
};
/** Re-hash the opened canonical regular file; a swapped FIFO must never block. */
export declare function pinnedFile(file: SourceFile, allowHardlinks?: boolean): Promise<void>;
export declare function validatePlatformCopy(value: NonNullable<Content['platformCopy']>): void;
export declare function materializeSelectionCover(record: AsrPreparationRecord, plan: SemanticSelectionPlan): RenderSelection;
export declare function validateCoverIntent(content: RendererInput['content'], source: RendererInput['source'], styles: Styles, targets: Target[]): void;
/** The same engine serves Remote and model tools; callers cannot select an owner or store path. */
export declare class VideoSettingsEngine {
    readonly bindings: VideoSettingsBindings;
    readonly store: VideoSettingsStore;
    private readonly bootId;
    private readonly operations;
    private readonly controller;
    private readonly selectionInputRejections;
    private readonly preMediaRejections;
    private readonly asrOperations;
    constructor(bindings: VideoSettingsBindings);
    close(): Promise<void>;
    private identity;
    /** Capture one trusted queue-policy revision through the existing scoped member authority. */
    captureGenerationQueuePolicy(scope: {
        ownerKey: string;
    }, control: {
        signal?: AbortSignal;
        assertCurrent(): void;
    }): Promise<{
        configured: number;
        verifiedLimit: null;
        check(): void;
        assertCurrent(): Promise<void>;
    }>;
    private captureGenerationQueuePolicyInternal;
    /** Fresh private Host read; a member preference is not a verified provider quota. */
    readGenerationConcurrency(): Promise<{
        configured: number;
        verifiedLimit: null;
    }>;
    private readGenerationConcurrencyInternal;
    private owned;
    private draft;
    private grant;
    private currentTask;
    private task;
    /** Resolve proven task inputs without backfilling a historical creation baseline. */
    private taskStyles;
    /** Host-only read of existing member drafts; never an invocation or snapshot rewrite. */
    readGenerationPlanImpact(configId: string, captured: {
        accountOwner: unknown;
        assertCurrent(): void;
    }): Promise<{
        state: 'complete';
        count: number;
        items: {
            draftId: string;
            name: string;
            reason: string;
            locator: {
                section: string;
                draftId: string;
            };
        }[];
        scope: string;
    }>;
    private fontSelection;
    private fonts;
    private resolveDefaultFontFallback;
    /** Validate JSON at both wire and tool boundaries, then preserve one captured member across every await. */
    call(request: VideoSettingsRequest, caller?: Caller, signal?: AbortSignal): Promise<VideoSettingsResponse>;
    /** Host-only Ark preparation reads the selected text and material bytes. No provider task is created. */
    prepareGeneration(input: GenerationPreparationRequest | NamedGenerationPreparation, caller: Caller, control: {
        readHuman: () => unknown;
        signal?: AbortSignal;
        rightsRoot?: string;
    }): Promise<JsonValue>;
    private prepareNamedGeneration;
    private prepareGenerationInternal;
    /** Re-render an exact granted work version through the same version allocator. */
    repairWork(request: Extract<VideoWorkActionRequest, {
        action: 'repair' | 'reviseSubtitle';
    }>, bound: BoundVideoExecution, caller: Caller | undefined, control: {
        signal?: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<RenderReceipt>;
    private repairWorkInternal;
    /** Safe word indices for exactly the transcript sequence consumed by reviseSubtitle. */
    proofreadWork(bound: BoundVideoExecution, caller: Caller | undefined, control: WorkReadControl): Promise<WorkProofread>;
    /** Host report authority only: recheck source grants without another ingest/probe. */
    assertReportSource(input: RendererInput, caller: Caller | undefined, control: WorkReadControl & {
        verifyBytes?: boolean;
    }): Promise<void>;
    private prepareEditedCover;
    /** A delivered provider video needs no render receipt or original ASR to receive its first cover. */
    private repairGeneratedCover;
    private readWork;
    private perform;
    private dispatch;
    private readTranscriptWords;
    private clip;
    private authorizedSource;
    private editing;
    /** Every result/read uses the current grant document, not the grant captured at start. */
    private inputAccess;
    private comparison;
    private frame;
    private source;
    private pinnedContentFile;
    private content;
    private verifyInput;
    private verifyParents;
    private verifyResult;
    private verifyRequest;
    private evidence;
    private evidenceJson;
    private verifyArtifacts;
    /** Verify the new producer graph through its declared, hashed receipt; legacy graphs keep their old path. */
    private singleFinalEvidence;
    private verifySubtitleFacts;
    private mediaFailure;
    private preview;
    private checkPreview;
    private artifact;
    private asrKey;
    private preparationView;
    private asrRecord;
    private checkAsrSelection;
    private asrMigrationRequired;
    private writerQuiescent;
    private observePreparation;
    private selectionEvidence;
    private preparedSelectionContext;
    private checkedSelectionSources;
    private completeSelection;
    private preparationAction;
    private prepareRenderAsr;
    private claimRender;
    private settleRenderAdmission;
    private render;
    private publicationReceipt;
    /** Keep the original upload grants alongside the Store epoch; never replace them after selection. */
    private captureCommitAuthority;
    private recoverPublication;
    private renderInternal;
}
export {};
//# sourceMappingURL=engine.d.ts.map