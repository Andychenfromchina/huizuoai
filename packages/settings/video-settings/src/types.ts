/** Browser-safe video settings contracts. No runtime, filesystem, or Node imports. */
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment/types';
export const SUBTITLE_RATIOS = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'] as const
export type SubtitleRatio = typeof SUBTITLE_RATIOS[number];
export type AdditionalSubtitleRatio = Exclude<SubtitleRatio, '9:16'>;
export type Orientation = 'vertical' | 'horizontal';
export type Target = {
    kind: 'subtitle';
    ratio?: SubtitleRatio;
} | {
    kind: 'cover';
    platform: string;
    orientation: Orientation;
} | {
    kind: 'editing';
} | {
    kind: 'generation';
};
export type Scope = 'preview' | 'task' | 'defaults';
export interface TaskRef {
    sessionId: string;
    taskId: string;
}
export interface DraftRef {
    draftId: string;
    version: number;
}
export interface Canvas {
    width: number;
    height: number;
}
export type Align = 'left' | 'center' | 'right';
export type Overflow = 'warn' | 'wrap' | 'fit-font';
export interface Stroke {
    enabled: boolean;
    color: string;
    widthPx: number;
}
export interface FontFace {
    fontId: string;
    faceIndex: number;
}
export interface SubtitleStyle {
    fontId: string;
    enabled: boolean;
    referenceCanvas: Canvas;
    fontSizePx: number;
    color: string;
    stroke: Stroke;
    x: number;
    y: number;
    align: Align;
    maxLines: number;
    maxCharsPerLine: number;
    lineSpacingPx: number;
    safeLeft: number;
    safeRight: number;
    overflow: Overflow;
}
export interface CoverText {
    fontId: string;
    sizeMode: 'classic-fit' | 'manual';
    fontSizePx: number;
    color: string;
    stroke: Stroke;
    align: Align;
    x: number;
    y: number;
    maxLines: number;
    lineSpacingPx: number;
}
export interface CoverSubtitle extends CoverText {
    enabled: boolean;
    positionMode: 'after-title' | 'absolute';
    gapEm: number;
}
export interface CoverBackground {
    fit: 'cover' | 'contain';
    cropPolicy: 'classic' | 'full-source';
    zoom: number;
    focusX: number;
    focusY: number;
    autoBrightness: boolean;
    brightness: number;
    gradient: {
        enabled: boolean;
        start: number;
        strength: number;
    };
}
export interface CoverStyle {
    canvas: Canvas;
    background: CoverBackground;
    title: CoverText;
    subtitle: CoverSubtitle;
    titleAnchor: 'classic-reference' | 'visible-center';
    textMaxWidth: number;
    safeInset: number;
    overflow: Overflow;
}
export type Style = SubtitleStyle | CoverStyle | EditingPreferences | GenerationPlan;
export interface Styles {
    schemaVersion: 1;
    editing?: EditingPreferences;
    generation?: GenerationPlan;
    /** The original 9:16 value stays authoritative; the other ratios have independent values. */
    subtitle: SubtitleStyle;
    subtitleRatios?: Partial<Record<AdditionalSubtitleRatio, SubtitleStyle>>;
    covers: Record<string, {
        vertical: CoverStyle;
        horizontal: CoverStyle;
    }>;
}
export type SubtitlePatch = Partial<Omit<SubtitleStyle, 'referenceCanvas' | 'stroke'>> & {
    referenceCanvas?: Partial<Canvas>;
    stroke?: Partial<Stroke>;
};
export type CoverTextPatch = Partial<Omit<CoverText, 'stroke'>> & {
    stroke?: Partial<Stroke>;
};
export type CoverPatch = Partial<Omit<CoverStyle, 'canvas' | 'background' | 'title' | 'subtitle'>> & {
    canvas?: Partial<Canvas>;
    background?: Partial<Omit<CoverBackground, 'gradient'>> & {
        gradient?: Partial<CoverBackground['gradient']>;
    };
    title?: CoverTextPatch;
    subtitle?: CoverTextPatch & Partial<Pick<CoverSubtitle, 'enabled' | 'positionMode' | 'gapEm'>>;
};
/** One wire shape: optional-only union branches would strip another target's fields during decode. */
export type StylePatch = Omit<SubtitlePatch, 'color'> & CoverPatch & Omit<EditingPatch, 'color'> & GenerationPatch & {
    color?: SubtitleStyle['color'] | EditingPatch['color'];
};
export type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue;
};
export interface Change {
    path: string;
    before: JsonValue;
    after: JsonValue;
}
export interface FontInfo extends FontFace {
    family: string;
    style: string;
    available: boolean;
    label?: string;
    chineseRecommended?: boolean;
    glyphSample?: string;
    glyphCheck?: 'SUPPORTED' | 'MISSING' | 'UNVERIFIED';
    missingGlyphs?: string[];
    reason?: string;
}
/** Resolved, pinned renderer input; never substitute an unavailable face. */
export interface FontPin extends FontFace {
    path: string;
    sha256: string;
    family: string;
    style: string;
}
export interface RendererIdentity {
    /** Current pinned producer receipt semantics; legacy snapshots omit this. */
    receiptPolicy?: 'codec-peak-v1';
    schemaVersion: 1;
    files: {
        path: string;
        sha256: string;
        bytes: number;
    }[];
}
export interface PlatformInfo {
    id: string;
    label: string;
    covers: Record<Orientation, {
        production: boolean;
        upload: boolean;
        note?: string;
        source?: string;
    }>;
}
export interface SourceFile {
    path: string;
    sha256: string;
}
export type SourceRef = (SourceFile | {
    sampleId: string;
} | {
    sourceId: string;
}) & {
    frameSeconds?: number;
};
export type Source = SourceRef;
export interface BoundSource {
    sourceId: string;
    sha256: string;
    kind: 'image' | 'video' | 'audio';
    frameSeconds?: number;
}
/** Final visible text removes only sentence-final Chinese/English periods, commas and question marks.
 * Preserve internal punctuation, percentages, decimals, units and other symbols; original human exceptions remain scoped.
 * Derive equivalent text before the applicable request is frozen; preserve raw evidence, timing and layout.
 * Existing pinned inputs and frozen content are not rewritten. No model-provided policy flag is authority. */
export interface Content {
    platformCopy?: Partial<Record<'douyin' | 'wechat_channels' | 'kuaishou', {title:string;description:string;lead?:string}>>;
    title?: string;
    subtitle?: string;
    subtitleText?: string;
    /** Explicit authored timing in source seconds; not ASR evidence. */
    subtitleCues?: { text: string; start: number; end: number; layers?: { trackId: string; text: string; layout: {x?:number;y?:number;fontSizePx?:number;color?:string;maxLines?:number;maxCharsPerLine?:number;lineSpacingPx?:number;align?:'left'|'center'|'right'} }[] }[];
    /** Pinned SRT/VTT input, parsed once into authored cues. */
    subtitleFile?: SourceFile;
    /** Provenance is assigned by the Host, never inferred from transcript coverage. */
    subtitleProvenance?: 'ASR' | 'SUBTITLE_FILE' | 'USER_EDITED';
    transcriptRefs?: SourceFile[];
    wav?: SourceFile;
}
export interface SampleAvailability {
    status: 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN';
    code: string | null;
}
export interface SampleInfo {
    sampleId: string;
    label: string;
    kind: 'image' | 'video';
    provenance: string;
}
export interface ArtifactFile {
    /** Existing single-final renderer contract. */
    renderGraphVersion?: 1;
    /** Relative to the Host-owned output root; not a browser URL. */
    path: string;
    sha256: string;
    platform?: string;
    orientation?: Orientation;
    role?: string;
    parentSha256?: string;
    startSeconds?: number;
    endSeconds?: number;
    bytes?: number;
    /** An authenticated Host projection, when the carrier supplies one. */
    displayUrl?: string;
}
/** Nonvisual evidence retains its real type and never invents image dimensions. */
export type Artifact = ArtifactFile & ({
    kind: 'video' | 'cover' | 'preview' | 'master';
    width: number;
    height: number;
} | {
    kind: 'audio' | 'transcript' | 'receipt';
    width?: never;
    height?: never;
});
export interface PreviewArtifactRef {
    artifactPath: string;
    sha256: string;
    sourceSha256: string;
    parentSha256?: string;
    clip?: Clip;
}
export interface Preview {
    editing?: EditingEvidence;
    comparison?: {
        before: PreviewArtifactRef | null;
        after: PreviewArtifactRef | null;
        unavailableReason?: string;
    };
    previewId: string;
    requestId: string;
    inputSha256: string;
    draftId: string;
    draftVersion: number;
    target: Target;
    settingsSha256: string;
    sourceSha256: string;
    fontPins: FontPin[];
    artifacts: Artifact[];
    measurements: RendererResult['measurements'];
    warnings: string[];
    status: 'RENDERED_LOCAL';
}
export interface Draft extends DraftRef {
    baseRevision: string;
    target: Target;
    scope: Scope;
    task: TaskRef | null;
    style: Style;
    preview: Preview | null;
    previewRequestId?: string;
    dirty: boolean;
    updatedAt: number;
}
export interface VideoSettingsContext {
    kind: 'video-settings-context.v1';
    draftId: string;
    draftVersion: number;
    target: Target;
    scope: Scope;
    task: TaskRef | null;
    previewId: string | null;
    ownerEpoch: string;
}
/** Host-probed original source. Absence on old snapshots is preserved. */
/** Internal normalized media; the Host validates its exact receipt before use. */
export interface SourcePlan {
    mode: 'concat' | 'broll';
    clips: { source: SourceFile; startSeconds: number; endSeconds: number; atSeconds?: number; sourceTracks?: { video?: number; audio?: number } }[];
}
export interface MediaComposition {
    schemaVersion: 1;
    source: MediaIngest['originalSource'];
    input: { mode: 'concat' | 'broll'; primary: { source: MediaIngest['originalSource']; ingest: MediaIngest }; clips: { source: MediaIngest['originalSource']; ingest: MediaIngest; startSeconds: number; endSeconds: number; atSeconds?: number }[] };
    plan: { frameCount: number; durationSeconds: number; [key: string]: unknown };
    output: MediaIngest['originalSource'];
    receipt: SourceFile & { bytes: number };
}
export interface MediaIngest {
    schemaVersion: 1;
    originalSource: SourceFile & {
        kind: 'video';
    };
    workingSource: SourceFile & {
        kind: 'video';
    };
    clock: {
        id: string;
        videoStreamIndex: number;
        audioStreamIndex: number;
        frameRate: {
            numerator: number;
            denominator: number;
        };
        videoOriginSeconds: 0;
        audioOriginSamples: 0;
        nativeAudioRate: number;
        analysisSampleRate: 16000;
        frameCount: number;
        durationSeconds: number;
    };
    normalization: {
        mode: 'none' | 'vfr-cfr' | 'hdr-sdr-cfr' | 'timeline-cfr';
        parameters: JsonValue;
        implementationSha256: string;
        cacheKey: string | null;
        receipt: JsonValue;
    };
}
export interface SourceInspection {
    schemaVersion: 1;
    sourceSha256: string;
    ffprobeSha256: string;
    streamIndex: number;
    durationSeconds: number;
    colorPrimaries: string | null;
    colorTransfer: string | null;
    colorSpace: string | null;
    colorRange: string | null;
    avgFrameRate: string | null;
    rFrameRate: string | null;
    timeBase: string | null;
}
/** A member-edited subtitle line on the completed, edited word timeline. */
export interface SubtitleCueEdit {
    wordIndex: number;
    endWordIndex: number;
    text: string;
}
export interface RenderSnapshot {
    cueEdits?: SubtitleCueEdit[];
    dialoguePlan?: SemanticSelectionPlan;
    composition?: MediaComposition;
    ingest?: MediaIngest;
    sourceInspection?: SourceInspection;
    /** Explicit user-selected run parent; absent in legacy/default snapshots. */
    outputDirectory?: string;
    /** Exact authority used for this source; the Host rechecks it before reuse. */
    sourceBinding?: {
        sourceId: string;
    } | {
        sampleId: string;
    } | {
        sessionId: string;
    };
    workId?: string;
    displayId?: string;
    operationId?: string;
    reservationId?: string;
    id: string;
    sha256: string;
    ownerKey: string;
    sessionId: string;
    taskId: string;
    version: number;
    defaultsRevision: string;
    draftRefs: DraftRef[];
    styles: Styles;
    targets: Target[];
    fonts: FontPin[];
    rendererIdentity: RendererIdentity;
}
/** Host-private display copy; never a model argument or a transcript/word revision.
 * Bind the complete pre-clip semantic source stream, then apply only after original cue grouping.
 * Source/hash encoding, exact coverage and empty/layer rules: T3 SUBTITLE-DISPLAY-CONTRACT-R10.json. */
export interface SubtitleDisplayProjection {
    schemaVersion: 1;
    basis: 'TRANSCRIPT_WORDS' | 'AUTHORED_CUES';
    /** SHA-256 of the v1 source/owner/task/operation binding tuple; not display text or authority. */
    bindingSha256: string;
    /** Complete original source order, at most 20,000 units; no sparse or duplicate indices. */
    units: {
        sourceIndex: number;
        /** SHA-256 of this effective semantic unit before clip/remap/display, including timing/layers. */
        sourceSha256: string;
        /** May be empty for a verified empty display; the source unit and its cue remain. */
        text: string;
        /** Exact original layer order/IDs; text only, no timing or layout overrides. */
        layers?: { trackId: string; text: string }[];
    }[];
}
export interface EditedCoverBinding {
    ownerEpoch: string; sessionId: string; taskId: string; workId: string; workVersion: number;
    draftId: string; draftVersion: number; sourceSha256: string;
    target: {platform: string; orientation: Orientation}; canvas: {width:number; height:number};
}
export interface EditedCover {
    image: SourceFile; project: SourceFile; binding: EditedCoverBinding;
}
export interface RendererInput {
    /** Frozen private inputs for a cover revision. A clean master uses the completed video clock. */
    coverSource?: { image?: SourceFile; editing?: SourceFile; master?: SourceFile; originalRequest?: SourceFile };
    /** Existing image declarations owned by an earlier version in a copy-only revision. */
    reusedCovers?: (SourceFile & {platform: string; orientation: Orientation; snapshotSha256: string})[];
    /** Host-only execution budget; excluded from stable operation intent. */
    execution?: {
        schemaVersion: 1;
        scratchRoot: 'tmp';
        budgetMs: number;
        remainingTimeoutMs: number;
        /** Native advancing frames/time or completed stages renew this bounded stall window. */
        progressTimeoutMs?: number;
    };
    editing?: RendererEditing;
    clip?: Clip;
    subtitleRevision?: SubtitleRevision;
    /** Frozen with the existing intent/request; absent legacy inputs keep their original behavior. */
    subtitleDisplay?: SubtitleDisplayProjection;
    /** Host-pinned locked-dialogue.v2 evidence used only for inferred subtitle recovery. */
    lockedDialogue?: SourceFile;
    /** Adopted local word timing for pause removal when the generation script supplies display cues. */
    pauseAsr?: { transcripts: SourceFile[]; wav: SourceFile };
    schemaVersion: 1;
    mode: 'preview' | 'final';
    snapshot: RenderSnapshot;
    source: SourceFile & {
        kind: 'image' | 'video';
        frameSeconds?: number;
    };
    content: Omit<Content, 'transcriptRefs'> & {
        /** Preserve the original local draft as a publication artifact. It still needs publisher validation. */
        wechatTitleDraft?: true;
        transcripts?: SourceFile[];
        wav?: SourceFile;
        /** Host-resolved original-session uploads for one explicit cover revision. */
        editedCover?: EditedCover;
    };
    /** Newly allocated absolute output directory; only the Host sets it. */
    outputRoot: string;
    runtime: {
        ffmpeg: SourceFile;
        ffprobe: SourceFile;
    };
}
export interface RendererResult {
    /** Adapter-added pin; excluded from the renderer's on-disk result body. */
    evidence?: SourceFile & {
        bytes: number;
    };
    editing?: EditingEvidence;
    schemaVersion: 1;
    status: 'RENDERED_LOCAL';
    snapshotId: string;
    snapshotSha256: string;
    sourceSha256: string;
    requestSha256: string;
    requestFileSha256: string;
    artifacts: Artifact[];
    measurements: {
        [key: string]: JsonValue;
    };
    warnings: string[];
}
export interface RendererCapabilities {
    fonts: (FontPin & Partial<FontInfo> & {
        available: boolean;
        reason?: string;
    })[];
    rendererIdentity: RendererIdentity;
    limits: Record<string, number>;
    sampleAvailability?: SampleAvailability;
    samples: {
        provenance?: string;
        sampleId: string;
        label: string;
        source: RendererInput['source'];
        wav?: SourceFile;
        transcripts?: SourceFile[];
    }[];
}
export interface RenderReceipt {
    work_id?: string;
    display_id?: string;
    operation_id?: string;
    reservation_id?: string;
    editing?: EditingEvidence;
    /** Scoped facts recorded only after the Host's existing file checks complete. */
    facts?: RenderFacts;
    schema_version: 'baishang-video-settings-render.v1';
    task_id: string;
    session_id: string;
    version: number;
    redo_of_version: number | null;
    snapshot: {
        id: string;
        sha256: string;
        path: string;
        file_sha256: string;
    };
    request_sha256: string;
    output_root: string;
    artifacts: Artifact[];
    manifest_path: string;
    manifest_sha256: string;
}
export type RenderFactCheck = 'RENDER_BINDING_VERIFIED' | 'INPUT_FILES_VERIFIED' | 'RENDER_REQUEST_FILE_VERIFIED' | 'ARTIFACT_FILES_VERIFIED' | 'PREVIEW_PARENTS_VERIFIED' | 'SNAPSHOT_FILE_VERIFIED';
export interface RenderWarning {
    code: 'ASR_ACCURACY_UNVERIFIED' | 'BROWSER_PREVIEW_AUDIO_AAC_FORMAL_MASTER_PCM16' | 'PREVIEW_AUDIO_REENCODED_AAC_FORMAL_AUDIO_UNCHANGED' | 'SYNTHETIC_PREVIEW_NOT_ASR' | 'PRODUCIBLE_NOT_USED_BY_CURRENT_UPLOAD' | 'LOW_OR_MISSING_WORD_CONFIDENCE' | 'BLACK_SPAN' | 'FIRST_FRAME_BLACK' | 'SILENCE_SPAN' | 'CLIPPED_PCM_SAMPLES' | 'LOUDNESS_TARGET_MISSED';
    message?: string;
    target?: Target;
}
export interface RenderFacts {
    /** Original recognition remains review-required after editing or text correction. */
    asr?: AsrReviewEvidence;
    /** Present together on new receipts; absent on historical receipts. Path is output-root relative. */
    rendererResult?: SourceFile & {
        bytes: number;
    };
    rendererWarnings?: string[];
    schemaVersion: 1;
    stage: 'LOCAL_RENDER_COMPLETED';
    /** Reservation intent digest, distinct from the renderer request digest. */
    requestDigest: string;
    requestFileSha256: string;
    checks: RenderFactCheck[];
    /** Bounded renderer measurements, not an ASR or visual-quality assessment. */
    measurements: {
        renderer?: RendererResult['measurements'];
        targets?: {
            target: Target;
            canvas: Canvas;
        }[];
        editing?: {
            beforeDurationSeconds: number;
            afterDurationSeconds: number;
            pauseReducedSeconds?: number;
        };
    };
    warnings: RenderWarning[];
}
export interface DurationFailureDetails {
    achievableMinSeconds: number;
    achievableMaxSeconds: number;
    requestedMinSeconds: number;
    requestedMaxSeconds: number;
    frameDurationSeconds: number;
}
/** Member preference only; never a paid-generation grant. Amounts are exact micro-CNY. */

/** Read-only setup evidence from the existing Host; never execution permission. */
export type MediaReadinessPlatformCheck =
    | { state: 'READY'; code: null }
    | { state: 'UNAVAILABLE'; code: string };
export type MediaReadinessDependencies =
    | { state: 'READY'; code: null; verification: 'PINNED_FILES_ONLY_INFERENCE_NOT_RUN' }
    | { state: 'UNAVAILABLE'; code: string; verification: 'NOT_RUN' | 'FAILED' };
export type MediaReadinessDirectory = {
    role: 'materials' | 'output' | 'storage';
} & (
    | { path: null; state: 'NOT_CONFIGURED'; code: 'MEDIA_DIRECTORY_NOT_CONFIGURED' }
    | { path: string; state: 'UNAVAILABLE'; code: 'MEDIA_DIRECTORY_CHANGED' | 'MEDIA_DIRECTORY_UNAVAILABLE' | 'MEDIA_DIRECTORY_PERMISSION_DENIED' | 'SOURCE_NOT_FOUND' }
    | { path: string; state: 'READY'; code: null; device: string; inode: string; permissionCheck: 'ACCESS_AND_DIRECTORY_READ' }
);
/** Decimal byte strings preserve filesystem values beyond Number.MAX_SAFE_INTEGER. */
export interface MediaReadinessVolume {
    device: string;
    estimatedBytes: string;
    freeBytes: string;
    requiredFreeBytes: string;
    paths: { path: string; inode: string; role: 'output' | 'storage'; estimatedBytes: string }[];
}
export type MediaReadinessDisk = {
    targetFreeBytes: 100000000000;
    volumes: MediaReadinessVolume[];
} & (
    | { state: 'READY'; targetMet: boolean; code: null; scope: 'SETUP_HEADROOM_ONLY_TASK_REQUIRED_BYTES_CHECKED_BEFORE_WRITE' }
    | { state: 'UNAVAILABLE'; code: string }
);
export type MediaReadiness = {
    schemaVersion: 1;
    /** READY describes this inspection; targetMet:false is still allowed. Task writes recheck estimates. */
    state: 'READY' | 'UNAVAILABLE';
    platform: {
        installation: MediaReadinessPlatformCheck & { minimumMacOS: 15 };
        asr: MediaReadinessPlatformCheck & { minimumMacOS: 15 };
    };
    dependencies: MediaReadinessDependencies;
    /** Host emits the three roles once each; the wire also checks this invariant. */
    directories: MediaReadinessDirectory[];
    disk: MediaReadinessDisk;
} | {
    /** No Host binding: retain minimal unknown evidence without inventing checked fields. */
    schemaVersion: 1;
    state: 'UNAVAILABLE';
    platform: { installation: { state: 'UNKNOWN' }; asr: { state: 'UNKNOWN' } };
    dependencies: { state: 'UNAVAILABLE'; code: 'MEDIA_READINESS_UNAVAILABLE' };
    directories: [];
    disk: { state: 'UNKNOWN'; code: 'MEDIA_READINESS_UNAVAILABLE' };
};
/** Saved original run from the existing Host journal; never a new execution grant. */
export interface TaskRunRecord {
    schema: 'huizuo-task-run.v1';
    /** Stable original execution.key, retained even when stopBinding is null. */
    id: string;
    sentence: { text: string; humanMessageId: string; contentSha256: string; capturedAt: string };
    /** Actual bound Host pipeline plan; distinct from the planner-only acceptance fixtures. */
    plan: {
        source: 'HOST_PIPELINES';
        items: {
            id: string; kind: 'produce' | 'seedance' | 'publish'; settingsSha256: string;
            dependsOn: string[]; title: string | null; roles: string[];
            generation: { duration: number | null; ratio: string | null } | null;
            publication: { platforms: string[]; unsupported: string[] } | null;
        }[];
    };
    steps: {
        pipelineId: string; callId: string; operationId: string | null; stage: string; tool: string;
        state: string; startedAt: string | null; endedAt: string | null; reasonCode: string | null;
    }[];
    result: {
        status: TaskExecutionReport['status'];
        items: TaskExecutionReport['items'];
        stop: TaskExecutionReport['stop'];
    };
    time: { startedAt: string; updatedAt: string; finishedAt: string | null; elapsedMs: number | null };
    cost: TaskExecutionReport['items'][number]['cost'];
    failureReasons: { pipelineId: string; callId: string | null; code: string; message: string | null; at: string | null }[];
}

/** Projection of existing Host records, not a model assertion or a second task store. */
export interface TaskExecutionReport {
    /** Missing or null on legacy records; saved original run, never a stop permission. */
    run?: TaskRunRecord | null;
    schema: 'huizuo-task-report.v1';
    task: TaskRef;
    /** Exact active execution locator, never authority. Missing on legacy reports means stopping is unavailable. */
    stopBinding: string | null;
    status: 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'STOPPED' | 'FAILED';
    defaultsRevision: string | null;
    items: {
        id: string; kind: 'edit' | 'generate' | 'publish'; dependsOn: string[];
        state: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'SKIPPED' | 'UNKNOWN' | 'STOPPED';
        reasonCode: string | null; workId: string | null; version: number | null;
        sourceRef: string | null; originalRequestId: string | null; platform: string | null; url: string | null;
        cost: { amountUnits: string | null; currency: 'CNY'; amountScale: 1000000; evidence: 'UNKNOWN' | 'LOCAL_LEDGER' | 'PROVIDER' };
        adaptations: string[];
    }[];
    stop: { requestedAt: string; localBarrierAt: string | null; remoteAccepted: boolean } | null;
}


export interface GenerationCostPolicyInput {
    mode: 'always' | 'threshold';
    currency: 'CNY';
    amount_scale: 1000000;
    max_amount_units: string | null;
}
export interface GenerationReadinessCheck {
    state: 'ready' | 'blocked' | 'unknown';
    code: string | null;
}
export interface GenerationReadiness {
    schemaVersion: 1;
    localState: 'ready' | 'blocked';
    provider: GenerationReadinessCheck;
    credential: GenerationReadinessCheck;
    /** Account directory advice; zero roles is valid. Only selected roles gate preparation. */
    roles: GenerationReadinessCheck & { readyCount: number; totalCount: number };
    policy: GenerationReadinessCheck;
    catalog: GenerationReadinessCheck;
    ffmpeg: GenerationReadinessCheck;
    providerVerification: 'NOT_RUN';
}
export interface GenerationConcurrency {
    ownerEpoch: string;
    revision: string;
    maxConcurrent: number;
    effectiveMaxConcurrent: number;
    verifiedProviderLimit: null;
}
export type VideoSettingsRequest = {
    action: 'readIdentity';
    traceId?: string;
} | {
    action: 'readGenerationConcurrency';
    ownerEpoch: string;
} | {
    action: 'saveGenerationConcurrency';
    ownerEpoch: string;
    expectedRevision: string;
    maxConcurrent: number;
} | {
    action: 'prepareSelectionFrames';
    ownerEpoch: string;
    task: TaskRef;
    operationId: string;
    expectedAttemptId: string;
    timestamps: number[];
} | {
    action: 'readPreparation';
    selectionOffset?: number;
    ownerEpoch: string;
    task: TaskRef;
    operationId: string;
} | {
    action: 'retryPreparation' | 'cancelPreparation';
    ownerEpoch: string;
    task: TaskRef;
    operationId: string;
    expectedAttemptId: string;
} | {
    action: 'read';
    traceId?: string;
    projection?: 'metadata' | 'fonts' | 'capabilities' | 'generation' | 'preparations';
    draftId?: string;
    sessionId?: string;
    includePersistenceBinding?: true;
} | {
    action: 'ensureTask';
    ownerEpoch: string;
} | {
    action: 'openDraft';
    ownerEpoch: string;
    target: Target;
    scope?: Scope;
    task?: TaskRef;
    contextSessionId?: string;
} | {
    action: 'patchDraft';
    ownerEpoch: string;
    ref: DraftRef;
    patch: StylePatch;
} | {
    action: 'resetDraft';
    ownerEpoch: string;
    ref: DraftRef;
} | {
    action: 'copyStyle';
    ownerEpoch: string;
    ref: DraftRef;
    targets: Target[];
} | {
    action: 'preview';
    ownerEpoch: string;
    ref: DraftRef;
    content: Content;
    source?: Source;
    clip?: Clip;
} | {
    action: 'saveDefault';
    ownerEpoch: string;
    ref: DraftRef;
    expectedRevision: string;
    previewId?: string;
} | {
    action: 'applyTask';
    ownerEpoch: string;
    ref: DraftRef;
    task: TaskRef;
    previewId?: string;
} | {
    action: 'render';
    ownerEpoch: string;
    /** Recover the existing operation only; a missing reservation must never allocate or render. */
    recoveryOnly?: true;
    /** Preserve the complete original video/audio while materializing only publication copy. */
    sourceCopy?: true;
    /** A stored pre-media rejection permits at most one explicitly bound successor. */
    continuation?: { expectedRevision: number; originalInputDigest: string; inputRevision: string; successorInputDigest: string };
    /** Select an original writer record; never supplies retry authority or private paths. */
    writerContinuation?: { recordId: string; preparedSha256: string };
    operationId?: string;
    task: TaskRef;
    draftRefs?: DraftRef[];
    targets: Target[];
    content: Content;
    source: Source;
    asrLanguage?: string;
    selectionGoal?: string;
    dialogueReview?: true;
    selectionPlan?: SemanticSelectionPlan;
    /** Private Host binding from the original generation job; not a model-provided script. */
    lockedDialogue?: SourceFile;
    sourceTracks?: { video?: number; audio?: number };
    sourcePlan?: SourcePlan
    selectionSources?: Array<{operationId:string;attemptId:string;transcriptSha256:string;ranges:Array<{startSeconds:number;endSeconds:number}>;dialogue?:NonNullable<SemanticSelectionPlan['dialogue']>}>;
    clip?: Clip;
    redoOfVersion?: number;
    outputDirectory?: string;
} | {
    action: 'artifact';
    ownerEpoch: string;
    previewId: string;
    artifactPath: string;
} | {
    action: 'bindSource';
    ownerEpoch: string;
    sessionId: string;
    receiptId: string;
    frameSeconds?: number;
} | {
    action: 'bindAudioSource';
    ownerEpoch: string;
    sessionId: string;
    receiptId?: string;
    source?: SourceFile;
} | {
    action: 'inspectPlan';
    ownerEpoch: string;
    ref: DraftRef;
    sessionId?: string;
} | {
    action: 'bindContext';
    ownerEpoch: string;
    ref: DraftRef | null;
    sessionId: string;
};
export interface ResponseIdentity {
    ownerKey: string;
    ownerEpoch: string;
    defaultsRevision: string;
}
/** Recognition evidence is independent of successful local media rendering. */
export interface AsrReviewEvidence {
    operationId: string;
    attemptId: string;
    status: 'TRANSCRIBED_NOT_QC';
    semanticQC: 'UNVERIFIED';
    warnings: JsonValue[];
    emptyResult: false;
}
/** Text-free, original ASR input coordinates from a typed producer validation failure. */
export interface AsrDiagnostic {
    schemaVersion: 1;
    reason: string;
    stage: 'TRANSCRIPT_VALIDATING' | 'TIMESTAMP_NORMALIZATION';
    segmentIndex: number | null;
    wordIndex: number | null;
    indexSpace: 'ORIGINAL_ASR_SEGMENT_WORDS';
    field: 'result' | 'text' | 'segments' | 'segment' | 'words' | 'word' | 'start' | 'end' | 'probability' | 'timing_groups';
    actual: null | boolean | number | {
        type: 'number';
        finite: boolean;
    } | {
        type: 'string' | 'array' | 'object';
        length: number;
    } | {
        type: 'unsupported';
    };
    constraint: string;
}
/** Safe current-operation read; filesystem and runtime bindings stay on the Host. */
export interface DialoguePlan {
    task: TaskRef; operationId: string; sourceSha256: string; wavSha256: string;
    coordinateSystem: 'SOURCE_WAV_ABSOLUTE_SECONDS';
    /** Omission retains full-source review; selected-ranges binds to this selection plan's ranges. */
    coverage?: 'all-words' | 'selected-ranges';
    /** Retain the original proposal budget when a later explicit revision replaces a proposal. */
    contextProposalCount?: number;
    corrections: {wordIndex:number;originalText:string;text:string;evidence:{
        kind:'AUDIO_REVIEW'|'USER_CONFIRMED'|'CONTEXT_ONLY'|'EXPLICIT_REVISION';note:string;
        context?:'COMMON_WORD'|'PROTECTED_ENTITY'|'AMOUNT'|'UNCERTAIN'}}[];
    sentences: {firstWordIndex:number;lastWordIndex:number}[];
}
/** A Host-issued frame reference in the original preparation attempt; never a path or source hash. */
export interface SelectionCoverFrameRef {
    operationId: string;
    attemptId: string;
    frameId: string;
}
/** Same visible-text rule as Content; explicit human wording remains the semantic source. */
export interface SelectionCover {
    title?: string;
    subtitle?: string;
    frame?: SelectionCoverFrameRef;
}
/** Host-owned evidence on the existing preparation attempt, never accepted as model arguments. */
export interface SelectionFrameEvidence {
    /** Must match the immutable selected.ingest.clock.id on this preparation. */
    clockId: string;
    /** Frozen before analysis from the original instruction and task; job.topic is not explicit user copy. */
    coverRequirements: { title: boolean; subtitle: boolean; frame: boolean };
    /** At most six distinct actual frames. Existing frame pins cannot be replaced. */
    frames: {
        frameId: string;
        requestedSeconds: number;
        observedFrameIndex: number;
        observedSeconds: number;
        png: SourceFile & { bytes: number; width: number; height: number };
        /** Captured only from successful settled read_image content, not its value or presentationMeta. */
        readImage?: {
            callId: string;
            parentCallId: string;
            attachment: ImageAttachmentRef;
        };
        /** Added only after the actual parent tool/result is committed and the exact image is found. */
        presentation?: {
            parentResultSeq: number;
            /** Counts image occurrences, as the existing image/offload event does, not all content blocks. */
            imageIndex: number;
        };
        /** Additional real parent calls only; keep the original readImage/presentation unchanged.
         * Host limits this append-only list to two attempts, including failed/pending ones.
         * Persist the actual parent call before one native read_image on the same verified PNG. */
        additionalPresentations?: {
            parentCallId: string;
            /** Same native receipt type; parentCallId must match this entry's actual parent. */
            readImage?: NonNullable<SelectionFrameEvidence['frames'][number]['readImage']>;
            /** Filled once, only from this parent's durable final image occurrence. */
            presentation?: NonNullable<SelectionFrameEvidence['frames'][number]['presentation']>;
        }[];
    }[];
    /** First accepted plan call; verify its retained original/additional image occurrences, then freeze all frame evidence. */
    planUse?: { callId: string; assistantMessageSeq: number };
}
/** Host-internal result; the employee projection omits PNG paths and carries native image blocks. */
export type SelectionFrameContext = {
    task: TaskRef;
    operationId: string;
    attemptId: string;
    /** Exact existing original/working pins, clock and normalization receipt; no guessed identity mapping. */
    ingest: MediaIngest;
    coordinateSystem: 'WORKING_SOURCE_SECONDS';
    frames: SelectionFrameEvidence['frames'];
} & (
    { speechEvidence: 'TRANSCRIBED'; wavSha256: string; transcriptSha256: string }
    | {
        speechEvidence: Exclude<AsrPreparationView['speechEvidence'], 'TRANSCRIBED'>;
        /** Present only for actual verified artifacts; never manufacture hashes or ASR success for visual evidence. */
        wavSha256?: string;
        transcriptSha256?: string;
    }
);
export type SemanticSelectionPlan = {
    cover?: SelectionCover;
    platformCopy?: Content['platformCopy'];
    attemptId: string;
    ranges: {startSeconds:number;endSeconds:number}[];
    reason: string;
} & (
    { transcriptSha256: string; dialogue?: DialoguePlan; basis?: never; evidenceFrames?: never }
    | {
        basis: 'VISUAL_FRAMES';
        evidenceFrames: SelectionCoverFrameRef[];
        transcriptSha256?: never;
        dialogue?: never;
    }
);
export interface SemanticSelectionContext {
    operationId:string;task:TaskRef;attemptId:string;goal:string;transcriptSha256:string;
    sourceSha256:string;wavSha256:string;
    durationSeconds:number;fps:number;speed:number;targetDuration:JsonValue;
    words:WorkWord[];offset:number;nextOffset:number|null;totalWords:number;
    request:JsonValue;semanticQC:'UNVERIFIED';
    coverRequirements?: { title: boolean; subtitle: boolean; frame: boolean };
}
/** Same original preparation; visual evidence does not assert speech, ASR success or permission to render. */
export type VisualSelectionContext = Pick<SemanticSelectionContext,
    'operationId' | 'task' | 'attemptId' | 'goal' | 'sourceSha256' | 'durationSeconds' | 'fps' |
    'speed' | 'targetDuration' | 'request' | 'semanticQC' | 'coverRequirements'> & {
    basis: 'VISUAL_FRAMES';
    coordinateSystem: 'WORKING_SOURCE_SECONDS';
    clockId: string;
    speechEvidence: AsrPreparationView['speechEvidence'];
};
export interface AsrPreparationView {
    speechEvidence: 'NO_AUDIO_STREAM' | 'EMPTY_TRANSCRIPTION_UNEXPLAINED' | 'TRANSCRIBED' | 'UNKNOWN';
    operationId: string;
    requestedOperationId?: string;
    processSettled: boolean;
    attempts: {attemptId: string; operationId: string; status: AsrPreparationView['status']; stage: AsrPreparationView['stage']; errorCode: string | null; processSettled: boolean}[];
    task: TaskRef;
    attemptId: string;
    status: 'PREPARING' | 'TRANSCRIBED_NOT_QC' | 'FAILED' | 'UNKNOWN';
    stage: 'ANALYZING' | 'MODEL_LOADING' | 'TRANSCRIBING' | 'TRANSCRIPT_VALIDATING' | 'ADOPTED' | 'STOPPED' | null;
    errorCode: string | null;
    diagnostic: AsrDiagnostic | null;
    normalizationRevision: 'WHISPER_SHARED_BOUNDARY_V2' | null;
    semanticQC: 'UNVERIFIED';
    warnings: JsonValue[];
    emptyResult: boolean | null;
    automaticRetry: false;
    /** Generic retry middleware must never replay a media operation. */
    retryable: false;
    recovery: {
        action: 'query' | 'reprocessRaw' | 'retryInference' | 'none';
        reason: string;
        willRunInference: boolean | null;
    };
    canRetry: boolean;
    parentAttemptId: string | null;
    processingRevision: string | null;
    reusedInference: boolean;
    hostAdopted: boolean;
    cancelled: boolean;
    render: {
        workId: string;
        version: number;
    } | null;
}
export type VideoSettingsSuccess = ResponseIdentity & {
    ok: true;
} & ({
    action: 'readGenerationConcurrency' | 'saveGenerationConcurrency';
    generationConcurrency: GenerationConcurrency;
} | {
    action: 'ensureTask';
    currentTask: TaskRef;
    created: boolean;
} | {
    action: 'selectionFramesPrepared';
    selectionFrames: SelectionFrameContext;
} | {
    action: 'readPreparation' | 'cancelPreparation' | 'retryPreparation';
    preparation: AsrPreparationView | null;
    selection?: SemanticSelectionContext | VisualSelectionContext;
    render?: RenderReceipt;
} | {
    action: 'read';
    features?: {perSourceSelection:1};
    preparations?: AsrPreparationView[];
    generationReadiness?: GenerationReadiness;
    styles: Styles;
    fonts: FontInfo[];
    platforms: PlatformInfo[];
    samples: SampleInfo[];
    sampleAvailability: SampleAvailability;
    limits: Record<string, number>;
    draft?: Draft;
    currentTask: TaskRef | null;
    taskBaseline?: {
        status: 'creation' | 'execution' | 'adoption' | 'migration-required';
        revision?: string;
    };
    persistenceBinding?: {
        root: string;
    };
} | {
    action: 'openDraft';
    draft: Draft;
} | {
    action: 'patchDraft';
    draft: Draft;
    changes: Change[];
} | {
    action: 'resetDraft';
    draft: Draft;
    changes: Change[];
} | {
    action: 'copyStyle';
    drafts: Draft[];
} | {
    action: 'preview';
    draft: Draft;
    preview: Preview;
} | {
    action: 'saveDefault';
    draft: Draft;
    styles: Styles;
    changes: Change[];
} | {
    action: 'applyTask';
    draft: Draft;
} | {
    action: 'selectionPrepared';
    selection: SemanticSelectionContext | VisualSelectionContext;
} | {
    action: 'render';
    render: RenderReceipt;
}
/** Verified preview images are capped at 8 MiB; rendered MP4 clips at 32 MiB. */
 | {
    action: 'artifact';
    mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'video/mp4';
    base64: string;
} | {
    action: 'bindSource';
    source: BoundSource;
} | {
    action: 'bindAudioSource';
    source: BoundSource;
} | ({
    action: 'inspectPlan';
    draft: Draft;
} & PlanInspection) | {
    action: 'bindContext';
    context: VideoSettingsContext | null;
    draft?: Draft;
});
export interface VideoSettingsError {
    stage?: string;
    operationId?: string;
    received_type?: 'missing' | 'null' | 'boolean' | 'integer' | 'number' | 'string' | 'array' | 'object';
    details?: {
        requiredBytes?: number; availableBytes?: number; stage?: string;
        conflictWordIndex?: number; wordStart?: number; wordEnd?: number;
        frameRate?: string; speed?: number;
        coordinateSystem?: 'SOURCE_WAV_ABSOLUTE_SECONDS';
        sourceSha256?: string; wavSha256?: string;
        requestedRanges?: {startSeconds:number;endSeconds:number}[];
        alignedRanges?: [number,number][];
        rangesTruncated?: boolean; automaticSnap?: 'NOT_APPLIED';
    };
    /** Dispatch facts only. UNKNOWN requires original-operation readback. */
    execution?: { state: 'NOT_STARTED' | 'UNKNOWN' };
    preMediaRejection?: { revision: number; inputDigest: string; inputRevision: string };
    code: string;
    message: string;
    retryable: boolean;
    field?: string;
    expected?: string;
    hint?: string;
    diagnostics?: {
        failureField?: string;
        resourceFacts?: {
            actualBytes?: number;
            maxBytes?: number;
            durationMilliseconds?: number;
            maxDurationMilliseconds?: number;
            frameCount?: number;
            maxFrames?: number;
            decodedAudioBytes?: number;
            maxDecodedAudioBytes?: number;
        };
        clockFacts?: {
            containerStartTime?: string | number | null;
            videoStartTime?: string | number | null;
            videoStartPts?: string | number | null;
            videoTimeBase?: string | number | null;
            audioStartTime?: string | number | null;
            audioStartPts?: string | number | null;
            audioTimeBase?: string | number | null;
        };
    };
}
export interface VideoSettingsFailure {
    ok: false;
    action: VideoSettingsRequest['action'];
    error: VideoSettingsError;
    ownerKey?: string;
    ownerEpoch?: string;
    defaultsRevision?: string;
    current?: Styles;
    draft?: Draft;
}
export type VideoSettingsResponse = VideoSettingsSuccess | VideoSettingsFailure | { ok: true; action: 'readIdentity'; ownerKey: string; ownerEpoch: string };
/** Editing preferences keep uploaded music opaque until Host snapshot compilation. */
export interface EditingPreferences {
    /** Delivery encoding, with existing H264 8-bit default. Bitrate is a target, not a final file-size guarantee. */
    /** Whole kept timeline speed, preserving pitch; source cut/cue coordinates stay unchanged. */
    speed?: number;
    outputEncoding?: { codec: 'h264' | 'hevc' | 'source-copy'; bitDepth?: 8 | 10; videoBitrateBps?: number; maxFileBytes?: number; audioCodec?: 'aac' | 'source-pcm' };
    /** Ordered, non-overlapping source-time intervals; explicit content selection before pause shortening. */
    selection?: { mode: 'keep' | 'remove' | 'keep-words'; ranges: { startSeconds: number; endSeconds: number }[] };
    /** Normalized rectangle in the oriented working picture; applied before output scaling. */
    crop?: { x: number; y: number; width: number; height: number };
    /** Fit within this pixel box, preserving source aspect; absence preserves working dimensions. */
    outputSize?: { width: number; height: number };
    pace: 'soothing' | 'natural' | 'tight';
    pause: 'preserve' | 'moderate' | 'tight';
    targetDuration: {
        mode: 'smart';
    } | {
        mode: 'range';
        minSeconds: number;
        maxSeconds: number;
    };
    color: {
        mode: 'auto';
    } | {
        mode: 'original';
    } | {
        mode: 'custom';
        brightness: number;
        contrast: number;
        saturation: number;
    };
    audio: {
        loudness?: { enabled: boolean; integratedLufs: number; truePeakDbtp: number; lra: number };
        originalEnabled: boolean;
        originalVolume: number;
        music: {
            mode: 'none';
        } | {
            mode: 'selected';
            sourceId: string;
            volume: number;
        };
    };
}
export type EditingPatch = Partial<Omit<EditingPreferences, 'audio' | 'color' | 'targetDuration'>> & {
    color?: {
        mode: 'auto';
    } | {
        mode: 'original';
    } | {
        mode: 'custom';
        brightness?: number;
        contrast?: number;
        saturation?: number;
    };
    targetDuration?: {
        mode: 'smart';
    } | {
        mode: 'range';
        minSeconds?: number;
        maxSeconds?: number;
    };
    audio?: Partial<Omit<EditingPreferences['audio'], 'loudness'>> & { loudness?: Partial<NonNullable<EditingPreferences['audio']['loudness']>> };
};
/** Safe selection: the Host resolves the private provider/credential binding. */
export interface ProviderSelection {
    configId: string;
    revision: string;
    model: string;
    endpointId?: string | null;
}
export interface Shot {
    id: string;
    roleId: string | null;
    voice: 'video' | 'doubao' | 'none';
    text: string;
    durationSeconds: number | null;
    referenceSourceIds: string[];
}
export interface GenerationPresentation {
    modelSubtitles?: boolean;
    titleCards?: boolean;
    localSubtitles?: boolean;
    localCover?: boolean;
}
export interface GenerationPlan {
    /** Sparse patch merges choices; an explicit empty object clears only these preferences. */
    presentation?: GenerationPresentation;
    taskType?: 'auto' | 'reference' | 'edit' | 'extend';
    watermark?: boolean;
    returnLastFrame?: boolean;
    provider: ProviderSelection | null;
    ratio: string;
    resolution: string;
    duration: {
        mode: 'fixed';
        seconds: number;
    } | {
        mode: 'auto';
    };
    generateAudio: boolean;
    count: 1;
    format: 'mp4' | 'mov';
    roles: {
        roleId: string;
        roleRevision: string;
    }[];
    references: {
        sourceId: string;
        kind: 'image' | 'video' | 'audio';
        role?: 'first_frame' | 'last_frame' | 'reference_image' | 'reference_video' | 'reference_audio';
    }[];
    shots: Shot[];
}
export type GenerationPatch = Partial<GenerationPlan>;
export interface PlanReadiness {
    filled: {
        state: 'complete' | 'incomplete';
        reasons: string[];
    };
    local: {
        state: 'ready' | 'blocked';
        reasons: string[];
    };
    verified: {
        state: 'verified' | 'unverified';
        checkedAt: string | null;
        scope: string | null;
        evidenceId: string | null;
        reasons: string[];
    };
}
export interface PlanInspection {
    readiness: PlanReadiness;
    providerOptions: {
        configId: string;
        revision: string;
        label: string;
        model: string;
        endpointId?: string | null;
        configured: boolean;
    }[];
    capabilities: {
        ratios: string[];
        resolutions: string[];
        minDurationSeconds: number | null;
        maxDurationSeconds: number | null;
        autoDuration: boolean;
        roleMode: string;
        voices: string[];
        reasons: string[];
    };
    affectedRoles: {
        roleId: string;
        reason: string;
        name?: string | null;
        locator?: {
            section: 'character';
            roleId: string;
        };
    }[];
    affectedPlans: {
        draftId: string | null;
        reason: string;
        name?: string | null;
        locator?: {
            section: 'video-generation';
            draftId: string;
        } | null;
    }[];
    impact?: {
        scope: 'current-draft';
        roles: {
            state: 'complete' | 'unknown';
            count: number | null;
        };
        plans: {
            state: 'complete' | 'unknown';
            count: number | null;
        };
    };
    preview: {
        kind: 'storyboard-illustration';
        parameters: GenerationPlan;
        shots: Shot[];
        warnings: string[];
    };
}
/** Music is resolved and pinned only when it is selected and authorized. */
export interface RendererEditing extends Omit<EditingPreferences, 'audio'> {
    audio: {
        loudness?: NonNullable<EditingPreferences['audio']['loudness']>;
        originalEnabled: boolean;
        originalVolume: number;
        music: {
            mode: 'none';
        } | {
            mode: 'selected';
            resource: SourceFile;
            volume: number;
        };
    };
}
export interface Clip {
    startSeconds: number;
    endSeconds: number;
}
export interface SubtitleRevision {
    originalMaster: SourceFile;
    baseTranscriptRefs: SourceFile[];
    replacements: {
        wordIndex: number;
        text: string;
    }[];
}
export interface EditingEvidence {
    /** Worker evidence is checked before being projected into render facts. */
    qc?: JsonValue;
    pauseReducedSeconds?: number;
    clip?: {
        requested: Clip | null;
        actualStartSeconds: number;
        actualEndSeconds: number;
    };
    settings: RendererEditing;
    source: SourceFile;
    runtime: {
        ffmpeg: SourceFile;
        ffprobe: SourceFile;
    };
    before: {
        durationSeconds: number;
        audioSamples: number;
        waveform: JsonValue;
    };
    after: {
        durationSeconds: number;
        audioSamples: number;
        waveform: JsonValue;
    };
    cuts: {
        sourceStartSeconds: number;
        sourceEndSeconds: number;
    }[];
    segments: {
        sourceStartSeconds: number;
        sourceEndSeconds: number;
        outputStartSeconds: number;
        outputEndSeconds: number;
    }[];
    subtitleMap: JsonValue;
    color: {
        [key: string]: JsonValue;
    };
    audio: {
        [key: string]: JsonValue;
    };
    artifacts: {
        path: string;
        sha256: string;
        bytes: number;
        kind: string;
    }[];
}
/** Host internal invocation data; never accepted from a model-selected owner/root. */
export interface ExecutionReservationInput {
    task: TaskRef;
    operationId: string;
    kind: 'make' | 'repair' | 'generate';
    baseVersion?: number;
    title: string;
    requestDigest: string;
    identities?: {
        [key: string]: JsonValue;
    };
    snapshot?: JsonValue;
}
export interface ExecutionReservation {
    receipt?: RenderReceipt;
    preparation?: JsonValue;
    preparationRetryable?: boolean;
    workId: string;
    displayId: string;
    version: number;
    reservationId: string;
    operationId: string;
    replayed: boolean;
    status: string;
}
/** Host-only input from the existing generation preparation tool, not a Remote action. */
export interface GenerationPreparationRequest {
    platformCopy?: Content['platformCopy'];
    cover?: { title?: string; subtitle?: string; frameSeconds?: number };
    settingsDraft: DraftRef & {
        ownerEpoch: string;
    };
    task: TaskRef;
    operationId: string;
    topic: string;
    basePromptPath: string;
    dialoguePath?: string;
}
export interface ExecutionEvent {
    eventId: string;
    operationId: string;
    workId: string;
    version: number;
    kind: 'started' | 'progress' | 'media_completed' | 'failed' | 'submission_unknown' | 'publishing_observed' | 'diagnostic';
    at: string;
    requestDigest: string;
    payload: {
        [key: string]: JsonValue;
    };
}
export interface WorkVersionSummary {
    version: number | null;
    status: string;
    startedAt: string;
    completedAt: string | null;
}
export interface WorkSummary {
    /** Recorded cover only; its HTTP fetch performs current authority and content verification. */
    thumbnail?: { state: 'recorded' | 'none' | 'unavailable'; version: number | null; sha256?: string; downloadUrl?: string };
    workId: string;
    displayId: string;
    title: string;
    createdAt: string;
    updatedAt: string | null;
    localDate: string | null;
    timezoneOffsetMinutes: number | null;
    sourceSessionId: string;
    sourceSessionAvailable: boolean;
    currentVersion: number | null;
    availableVersion: number | null;
    status: string;
    versions: WorkVersionSummary[];
}
/** R69 / UR-02 (C §4.2): the closed submission block of one paid request, as generation-status.js validates it. */
export interface GenerationSubmission {
    schemaVersion: 1;
    requestId: string;
    attemptCount: number;
    attempts: {
        n: number;
        at: string;
        outcome: 'ACCEPTED' | 'NOT_ACCEPTED_PROVEN' | 'RATE_LIMITED' | 'REJECTED' | 'UNKNOWN';
        httpStatus: number | null;
        providerCode: string | null;
    }[];
    originalCheck: {
        verdict: 'PENDING' | 'ACCEPTED' | 'NOT_ACCEPTED' | 'UNKNOWN';
        checkedAt: string;
        reads: number;
        reason: 'SETTLING' | 'EMPTY_WINDOW' | 'SEED_MATCH' | 'CANDIDATES_PRESENT' | 'AMBIGUOUS_CANDIDATES' | 'LIST_INCOMPLETE' | 'LIST_UNTRUSTED' | 'NO_POSITIVE_CONTROL' | 'RETENTION_EXCEEDED';
    } | null;
    tasksCreated: 0 | 1 | null;
}
/** R69 (C §4.2 v1.2, R69-REPORT-CONTRACT §2): one paid job as the card and the run report show it; never an amount. */
export interface GenerationCostJob {
    jobId: string;
    provider: 'volcengine-ark';
    model: string;
    spec: string;
    requestRef: string;
    providerTaskId: string | null;
    usage: { completionTokens: number; totalTokens: number | null } | null;
    status: 'QUEUED' | 'SUBMITTED' | 'COMPLETED' | 'NOT_CHARGED' | 'UNKNOWN';
    originalChecked: boolean;
    resubmissions: number;
}
/** Safe T1 durable status and trusted T3 display data; no native proof crosses Remote. */
export interface GenerationStatusView {
    schemaVersion: 1;
    durableJobId: string;
    revision: number;
    phase: 'PREPARING' | 'READY' | 'QUEUED' | 'SUBMITTING' | 'GENERATING' | 'DOWNLOADING' | 'QC' | 'DELIVERY_PENDING' | 'DELIVERED' | 'SUBMISSION_UNCERTAIN' | 'COLLECTION_STOPPED' | 'COLLECTION_DEADLINE_REACHED' | 'QC_FAILED' | 'FAILED' | 'CANCELLED';
    code: string | null;
    updatedAt: string;
    elapsedMs: number;
    queuePosition: number | null;
    taskIdKnown: boolean;
    canCancel: boolean;
    providerOutcome: 'UNKNOWN' | 'REJECTED' | 'SUCCEEDED' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
    /** Final provider rejection only. Retryable 429/5xx attempts remain in submission.attempts
     * and lifecycle.queue (RETRY_BACKOFF), with original-task reconciliation before another Create. */
    providerError?: {
        code: 'InvalidParameter' | 'InvalidRequest' | 'AuthenticationError' | 'PermissionDenied' | 'InvalidApiKey';
        field: 'submission' | 'model' | 'content' | 'resolution' | 'ratio' | 'duration' | 'generate_audio' | 'return_last_frame' | 'watermark' | 'output_format' | 'omni_reference_task_type';
        retryable: false;
        httpStatus: 400 | 401 | 403 | 422;
    } | null;
    usage?: { completionTokens: number; totalTokens: number | null } | null;
    usageCost?: GenerationUsageCost | null;
    /** R69 (C §4.2 v1.2, D's CostJob): the no-double-charge facts of this paid job, derived from this status. No amount,
     * currency or estimate (owner O12-A). */
    /** R69 / UR-02 (C §4.2): every POST of this paid request (the last ≤ 10, numbered up to attemptCount), the last check
     * of the original task, and tasksCreated (1 once a task is held, 0 only when no attempt was accepted, null otherwise). */
    submission?: GenerationSubmission;
    cost?: GenerationCostJob;
    providerBill: 'UNKNOWN';
    memberCharge: 'UNKNOWN';
    recovery?: {
        schemaVersion: 1;
        round: number;
        roundStart: number;
        failures: {
            ordinal: number;
            round: number;
            phase: 'GENERATING' | 'DOWNLOADING' | 'QC' | 'DELIVERY_PENDING' | 'SUBMISSION_UNCERTAIN';
            code: string;
            field: 'collection';
            at: string;
            revision: number;
            reason?: 'LITERAL_NON_PUBLIC' | 'DNS_EMPTY' | 'DNS_NON_PUBLIC' | 'DNS_FAMILY_MISMATCH' | 'UNKNOWN';
            resourceId?: 'video' | 'last_frame' | 'UNKNOWN';
        }[];
        reason: 'TWO_FAILURES' | 'RECOVERY_PREREQUISITE_REQUIRED' | 'OUTCOME_UNKNOWN' | null;
        providerTaskId: string | null;
        localTaskId: string;
        workId: string;
        version: string;
        sendFact: 'NOT_SENT' | 'UNKNOWN' | 'ACCEPTED' | 'REJECTED';
    };
}
/** Host-calculated video-token reference cost at the original frozen catalog rate; not a provider bill. */
export interface GenerationUsageCost {
    schema_version: 'ark-usage-cost.v1';
    catalog_revision: number;
    catalog_sha256: string;
    model: string;
    resolution: '480p' | '720p' | '1080p' | '4k';
    input_video_ms: number;
    completion_tokens: string;
    rate_micro_cny_per_million: string;
    currency: 'CNY';
    amount_scale: 1000000;
    amount_units: string;
    rounding: 'CEILING_MICRO_CNY';
    basis: 'USAGE_AT_FROZEN_RATE';
    scope: 'VIDEO_TOKENS_ONLY';
    provider_bill: 'UNKNOWN';
}
export interface GenerationQuoteCard {
    schemaVersion: 1;
    kind: 'seedance_quote';
    jobId: string;
    jobVersion: string;
    model: string;
    provider: { displayName: string };
    spec: { resolution: string; ratio: string; durationSeconds: number; generateAudio: boolean };
    characters: { name: string; usesVoice: boolean }[];
    estimate: { currency: 'CNY'; scale: 1000000; minUnits: string | null; maxUnits: string | null; basis: 'ESTIMATE_ONLY' | 'UNKNOWN' };
    expiresAt: string | null;
    requiresNativePaidConfirmation: false;
    providerBill: 'UNKNOWN';
    memberCharge: 'UNKNOWN';
}
export interface WorkGenerationView {
    status: GenerationStatusView;
    quoteCard?: GenerationQuoteCard;
}
export interface WorkDetail extends WorkSummary {
    coverEditorSources?: {target: {platform:string;orientation:Orientation}; canvas:{width:number;height:number}; sha256:string; projectSha256:string|null}[];

    /** Read-only state of postprocessing for this exact selected source version. */
    postprocess?: WorkPostprocessView | null;
    taskReport?: TaskExecutionReport;
    sections?: { basic: 'ready'; readiness: 'unknown' | 'loading' | 'ready'; progress: 'unknown' | 'loading' | 'ready'; proofreading: 'unknown' | 'loading' | 'ready'; publishing: 'unknown' | 'loading' | 'ready' };
    generation?: WorkGenerationView;
    /** D7-2: true on generation works; the 视频卡片 then offers its 生成方案 tab (read with readPlan). */
    planAvailable?: boolean;
    selectedVersion: number | null;
    outcome?: WorkOutcome;
    inheritedMusicEditing?: JsonValue;
    snapshot: JsonValue;
    identities: {
        [key: string]: JsonValue;
    };
    readiness: {
        state: 'known' | 'unknown' | 'unavailable';
        checks: PlanReadiness | null;
        reason: string | null;
    };
    progress: {
        state: string;
        stage: string | null;
        providerTaskId: string | null;
        actions: WorkAction[];
    };
    proofread: {
        paging?: { offset: number; total: number; nextOffset: number | null };
        state: 'available' | 'unavailable';
        master: WorkAsset | null;
        transcripts: WorkAsset[];
        checks: WorkCheck[];
        reason: string | null;
        sourceSha256: string | null;
        transcriptSha256s: string[];
        words: WorkWord[];
    };
    publishing: {
        state: 'known' | 'unknown';
        items: WorkPublication[];
        reason: string | null;
    };
    delivery: {
        state: 'available' | 'partial' | 'unavailable';
        artifacts: WorkAsset[];
        reason: string | null;
    };
    diagnostics: {
        state: 'recorded' | 'unavailable';
        items: WorkDiagnostic[];
        reason: string | null;
    };
    record: JsonValue;
}
export interface WorkPostprocessView {
    workId: string;
    sourceVersion: number;
    operationId: string;
    durableJobId: string | null;
    state: 'FAILED' | 'WAITING_SELECTION' | 'RUNNING' | 'UNKNOWN' | 'COMPLETED';
    code: string | null;
    resultVersion: number | null;
    retryAvailable: boolean;
}
export interface WorkOutcome {
    asr?: AsrReviewEvidence;
    partialMedia?: {
        status: 'FAILED_NOT_ACCEPTED';
        failedStage: string;
        completedTargets: Target[];
    };
    artifacts: (WorkAsset & {
        platform?: string;
        orientation?: Orientation;
        artifactRole?: string;
    })[];
    verification: {
        state: 'verified_scoped' | 'unknown';
        stage: 'LOCAL_RENDER_COMPLETED' | null;
        checks: {
            code: RenderFactCheck;
            state: 'passed';
            reason: null;
        }[];
        reason: 'FACTS_NOT_RECORDED' | 'FACTS_INVALID' | 'RESULT_NOT_COMPLETED' | null;
    };
    measurements: RenderFacts['measurements'] | null;
    warnings: RenderWarning[] | null;
    retainedRecords: {
        versions: number[];
        fileBytes: 'NOT_RECHECKED';
    };
    advice: {
        code: 'REVIEW_DURATION_RANGE';
        details: DurationFailureDetails;
    } | null;
}
/** Safe card metadata; download grants are only issued by the files operation. */
export interface WorkAsset {
    relativePath: string;
    kind: string;
    sha256: string;
    bytes: number | null;
    role: 'video' | 'master' | 'cover' | 'subtitle' | 'transcript' | 'audio' | 'receipt' | 'other';
}
export interface WorkCheck {
    code: string;
    state: 'passed' | 'failed' | 'unknown';
    reason: string | null;
}
/** Index is the exact flat word order consumed by this version's subtitle revision. */
export interface WorkWord {
    wordIndex: number;
    text: string;
    startSeconds: number;
    endSeconds: number;
}
export interface WorkAction {
    action: 'files' | 'openSourceSession' | 'resumeGeneration' | 'readPublication' | 'reviseSubtitle' | 'repair';
    enabled: boolean;
    reason: string | null;
}
export interface WorkPublicationPreview {
    state: 'available' | 'partial' | 'unavailable';
    workId: string;
    version: number | null;
    platform: string | null;
    account: string | null;
    manifestSha256: string | null;
    video: WorkPublicationMedia | null;
    portraitCover: WorkPublicationMedia | null;
    landscapeCover: WorkPublicationMedia | null;
    copy: {
        title: string | null;
        text: string;
        sha256: string;
        source: 'package-manifest';
    } | null;
    adoption: {
        state: 'unknown';
        items: JsonValue[];
        reason: string;
    };
    reason: string | null;
    source?: 'package-manifest';
}
export interface WorkPublicationMedia {
    relativePath: string;
    kind: string;
    sha256: string;
    bytes: number;
    downloadUrl: string | null;
}
export interface WorkPublication {
    preview?: WorkPublicationPreview;
    platform: string | null;
    account: string | null;
    status: string;
    at: string | null;
    evidenceId: string | null;
    reason: string | null;
}
export interface WorkDiagnostic {
    eventId: string | null;
    at: string | null;
    kind: string;
    category?: 'environment' | 'regression' | 'execution' | 'unknown';
    code: string;
    message: string | null;
}
export interface WorkFile {
    name: string;
    kind: string;
    relativePath: string;
    /** Verified artifact path; older file projections may omit it. */
    absolutePath?: string;
    sha256: string;
    bytes: number;
    mime: string;
    token: string;
    downloadUrl: string;
}
/** Recorded file that failed verification and has no file-action token. */
export interface RejectedWorkFile {
    relativePath: string;
    kind: string;
    sha256: string;
    code: string;
}
/** Mutations select a stored version, never a caller-chosen filesystem or provider binding. */
export type VideoWorkActionRequest = {
    action: 'resumeGeneration';
    ownerEpoch: string;
    workId: string;
    version: number;
} | {
    action: 'readPublication';
    ownerEpoch: string;
    workId: string;
    version: number;
    platform: string;
    account: string;
} | {
    action: 'reviseSubtitle';
    ownerEpoch: string;
    workId: string;
    version: number;
    operationId: string;
    /** Reconcile an already reserved operation; never reserve or render if it is absent. */
    recoveryOnly?: true;
    outputDirectory?: string;
    replacements: {
        wordIndex: number;
        endWordIndex?: number;
        text: string;
    }[];
} | {
    action: 'repair';
    ownerEpoch: string;
    workId: string;
    version: number;
    operationId: string;
    /** Reconcile an already reserved operation; never reserve or render if it is absent. */
    recoveryOnly?: true;
    outputDirectory?: string;
    draftRefs?: DraftRef[];
    targets?: Target[];
    musicOnly?: true;
    /** New cover files and explicitly replaced existing platform copy; the completed base supplies the unchanged video. */
    coverRevision?: { title?: string; subtitle?: string; frameSeconds?: number; platformCopy?: Content['platformCopy']; editedCover?: {imageReceiptId:string; projectReceiptId:string} };
};
/** UI control uses only the original work locator and revision; native proof stays in Host. */
export type VideoWorkGenerationRequest = {
    action: 'readGeneration';
    ownerEpoch: string;
    workId: string;
    version: number;
    durableJobId: string;
} | {
    action: 'cancelGeneration';
    ownerEpoch: string;
    workId: string;
    version: number;
    durableJobId: string;
    expectedRevision: number;
};
export interface VideoWorkGenerationResult {
    workId: string;
    version: number;
    durableJobId: string;
    generation: WorkGenerationView;
}
/** Original-session discovery does not submit or resume media work. */
export type OriginalRecoveryReadRequest = {
    action: 'listOriginalRecovery'; ownerEpoch: string; sessionId: string;
} | {
    action: 'inspectOriginalRecovery'; ownerEpoch: string; sessionId: string; taskId: string; operationId: string;
};
export type OriginalRecoverySource = {
    status: 'available' | 'archived' | 'missing' | 'unknown' | 'forbidden' | 'unbound'; reason: string | null;
};
export type OriginalRecoveryReadResult = {
    action: 'listOriginalRecovery'; sessionId: string; source: OriginalRecoverySource;
    items: { task: TaskRef; operationId: string; sourceSha256: string | null; status: string;
        attemptId: string; workId: string | null; canRecover: false }[];
    works: { workId: string; displayId: string; task: TaskRef;
        versions: { version: number; status: string; operationId: string }[] }[];
    reason: string | null;
} | {
    action: 'inspectOriginalRecovery' | 'recoverOriginalRecovery' | 'retryPostprocess'; source: OriginalRecoverySource;
    recovery: {
        postprocess: { workId: string; version: number; durableJobId: string } | null;
        task: TaskRef; operationId: string; sourceSha256: string | null; attemptId: string;
        canRecover: boolean; reason: string | null; state: string; delivered: boolean;
        workId: string | null; resultVersion: number | null; observation: string;
        history: { attemptId: string; status: string; code: string | null }[];
        previousRecovery: { revision: 'original-card-r65'; observation: string; attemptId: string;
            state: 'STARTED' | 'UNKNOWN' | 'COMPLETED' | 'PREPARED'; startedAt: string;
            resultVersion: number | null; code?: string | null } | null;
    };
};
export type VideoWorksRequest = OriginalRecoveryReadRequest | OriginalRecoveryWriteRequest | VideoWorkGenerationRequest | VideoWorkActionRequest | {
    /** UI-only exact task stop; the Host verifies all identities against its original journal. */
    action: 'stopTask';
    ownerEpoch: string;
    workId: string;
    version: number;
    task: TaskRef;
    stopBinding: string;
} | {
    action: 'sourceConversation';
    ownerEpoch: string;
    workId: string;
    version: number;
} | {
    action: 'list';
    ownerEpoch: string;
    traceId?: string;
    sort?: 'newest' | 'oldest';
    query?: string;
    status?: string;
    from?: string;
    to?: string;
    cursor?: string;
    limit?: number;
} | {
    action: 'detail';
    ownerEpoch: string;
    traceId?: string;
    projection?: 'basic' | 'readiness' | 'progress' | 'proofreading' | 'publishing';
    proofreadOffset?: number;
    proofreadLimit?: number;
    workId: string;
    version?: number;
} | {
    action: 'files';
    ownerEpoch: string;
    traceId?: string;
    workId: string;
    version: number;
} | {
    action: 'bindContext';
    ownerEpoch: string;
    sessionId: string;
    workId: string | null;
    version?: number;
} | {
    action: 'revokeGrant';
    ownerEpoch: string;
    workId: string;
    sessionId: string;
} | VideoWorkPlanRequest | VideoWorkPostprocessRequest | VideoDeliveryCheckRequest;
/**
 * One generation work's plan (生成方案 / 台词与分镜 / 视频模型), edited only in its 视频卡片 (owner decision D1).
 * `savePlan` is UI-only and optimistic: `expectedRevision` must equal the stored revision (0 before the first edit).
 * The result is a `WorkPlanView` (dsh-delivery-results lib/work-plan.js) carried as JsonValue.
 * Saving never starts a generation and never changes a version.
 */
export type VideoWorkPlanRequest = {
    action: 'readPlan';
    ownerEpoch: string;
    workId: string;
} | {
    action: 'savePlan';
    ownerEpoch: string;
    workId: string;
    expectedRevision: number;
    plan: JsonValue;
};
/**
 * UI-only original-operation continuation. The Host re-inspects the exact observation
 * and consumes its durable claim once; neither an attempt counter nor display state grants authority.
 */
export type OriginalRecoveryWriteRequest = {
    action: 'recoverOriginalRecovery';
    ownerEpoch: string;
    sessionId: string;
    taskId: string;
    operationId: string;
    expectedObservation: string;
};
export type VideoWorkPostprocessRequest = {
    action: 'retryPostprocess';
    ownerEpoch: string;
    workId: string;
    version: number;
    durableJobId: string;
    sessionId: string;
    taskId: string;
    operationId: string;
    expectedObservation: string;
};
export type DeliveryCheckMode = 'off' | 'observe' | 'auto';
export interface DeliveryCheckItem {
    schema_version: 'huizuo-needs-action.v1';
    itemId: string;
    kind: 'NEEDS_REVIEW' | 'PARTIAL' | 'OUTSIDE_PENDING' | 'CHOOSE_ONE';
    taskId: string | null;
    workId: string | null;
    version: number | null;
    title: string;
    reason: {reasonId: string; text: string; nextAction: string; nextActionKind?: string};
    action: {kind: 'OPEN_CARD' | 'RECHECK_ORDER' | 'CHOOSE_TASK' | 'SHOW_FILE'; label: string; args: JsonValue};
    createdAt: string;
    updatedAt: string;
}
export interface DeliveryRecoveryLog {
    at: string;
    taskId: string;
    stage: 'render' | 'generate' | 'subtitle' | 'cover' | 'card';
    version: number | null;
    trigger: 'RENDER_WRITTEN' | 'RENDER_ENDED' | 'ORDER_RECEIPT' | 'CARD_WRITE_FAILED' | 'SWEEP';
    evidence: JsonValue[];
    result: string;
    reasonId: string | null;
    mode: DeliveryCheckMode;
}
export type VideoDeliveryCheckRequest = {
    action: 'deliveryCheck.getMode' | 'deliveryCheck.list' | 'deliveryCheck.sweep';
    ownerEpoch: string;
} | {
    action: 'deliveryCheck.setMode';
    ownerEpoch: string;
    mode: DeliveryCheckMode;
} | {
    action: 'deliveryCheck.logs';
    ownerEpoch: string;
    taskId?: string;
};
export type VideoWorksResponse = ({
    ok: true;
    ownerKey: string;
    ownerEpoch: string;
} & (OriginalRecoveryReadResult | {
    action: 'list';
    items: WorkSummary[];
    nextCursor: string | null;
    history?: { state: 'indexing' | 'limited' | 'complete'; indexedSessions: number; totalSessions: number };
    needsAction?: DeliveryCheckItem[];
    deliveryMode?: DeliveryCheckMode;
} | {
    action: 'detail';
    work: WorkDetail;
} | {
    action: 'stopTask';
    result: {
        workId: string;
        version: number;
        /** Echo of the verified request key; the stopped report itself has stopBinding:null. */
        stopBinding: string;
        /** Success requires the original journal and local barrier confirmed; never remote cancellation. */
        taskReport: TaskExecutionReport;
    };
} | {
    action: 'files';
    files: WorkFile[];
    rejected?: RejectedWorkFile[];
} | {
    action: 'sourceConversation';
    workId: string;
    version: number;
    sourceConversation: SourceConversation;
} | {
    action: 'bindContext';
    workId: string | null;
    version: number | null;
} | {
    action: 'revokeGrant';
    revoked: boolean;
} | {
    action: VideoWorkActionRequest['action'] | VideoWorkPlanRequest['action'];
    result: JsonValue;
} | {
    action: VideoWorkGenerationRequest['action'];
    result: VideoWorkGenerationResult;
} | {
    action: 'deliveryCheck.getMode' | 'deliveryCheck.setMode';
    mode: DeliveryCheckMode;
} | {
    action: 'deliveryCheck.list' | 'deliveryCheck.sweep';
    mode: DeliveryCheckMode;
    items: DeliveryCheckItem[];
} | {
    action: 'deliveryCheck.logs';
    items: DeliveryRecoveryLog[];
})) | {
    ok: false;
    action: VideoWorksRequest['action'];
    error: VideoSettingsError;
};
/** A current observation, not a grant to navigate after the selected owner or version changes. */
export type SourceConversation = {
    status: 'available';
    reason: null;
    sessionId: string;
    workspace: {
        workspaceId: string;
        path: string;
    };
} | {
    status: 'archived' | 'missing' | 'unbound' | 'unknown' | 'forbidden';
    reason: string;
};

// Reports are validated by the Host's shared v1 report validator before transport.
export type RunReportSelector = { sessionId: string; ownerEpoch: string } &
  ({ runId: string; turn?: never } | { turn: number; runId?: never })
export interface RunReportEnvelope {
  sessionId: string; ownerKey: string; ownerEpoch: string
  origin: { turn: number; turnStartSeq: number; humanMessageId: string; callId: string }
  report: JsonValue
}
declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A run report advanced its revision; listeners may reread that exact report.
     * @mode emit
     * @param event - report identity and new revision.
     */
    'runReport/updated'(event: { runId: string; revision: number }): void
  }
}

export interface RunReportStopRequest { sessionId: string; ownerEpoch: string; runId: string; requestId: string }
export interface RunReportStopResult { runId: string; requestId: string; state: 'STOPPING' | 'STOPPED'; revision: number }

/** Explicit account list read, never a price or billing API request. */
export type RunReportAccountRequest = RunReportStopRequest
export interface RunReportRegenerateRequest extends RunReportStopRequest { stepId: string; workId: string; version: number }
export interface RunReportRegenerateResult { runId: string; requestId: string; newRunId: string; state: 'ACCEPTED' | 'FAILED' }
