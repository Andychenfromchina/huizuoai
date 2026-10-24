import type { Change, Clip, Content, CoverStyle, Draft, Preview, FontInfo, PlatformInfo, ResponseIdentity, SampleAvailability, SampleInfo, Source, Style, StylePatch, Styles, Target, TaskRef, VideoSettingsError, VideoSettingsRequest, VideoSettingsResponse } from '@deepseek-ai/dsh-video-settings/types';
import type { SubtitleRatioWorkspace } from './SubtitleRatios.tsx';
import type { GenerationPlan, PlanInspection } from '@deepseek-ai/dsh-video-settings/types';
/** Host operations used by UI and AI resolve through the same generated Remote. */
export type VideoSettingsCall = (request: VideoSettingsRequest, signal?: AbortSignal) => Promise<VideoSettingsResponse>;
/** UI projection; the Host remains authoritative for every draft and saved style. */
export interface VideoSettingsView {
    metadataRead?: {
        state: 'loading' | 'slow' | 'error';
        stage: string;
    } | undefined;
    pageTraceId?: string | undefined;
    identity?: ResponseIdentity | undefined;
    styles?: Styles | undefined;
    fontStatus: 'unknown' | 'loading' | 'ready' | 'error';
    resourceStatus: 'unknown' | 'loading' | 'ready' | 'error';
    fonts: readonly FontInfo[];
    platforms: readonly PlatformInfo[];
    samples: readonly SampleInfo[];
    sampleAvailability?: SampleAvailability | undefined;
    limits: Readonly<Record<string, number>>;
    draft?: Draft | undefined;
    /** Exact draft acknowledged by a successful defaults save in this member lifetime. */
    savedDraft?: Pick<Draft, 'draftId' | 'version'> | undefined;
    currentTask: TaskRef | null;
    busy: boolean;
    writeUncertain: boolean;
    previewing: boolean;
    adjacentPreview?: Preview | undefined;
    /** Optional projection from the adjacent draft, never inferred from the selected draft's dirty flag. */
    adjacentPreviewStale?: boolean | undefined;
    adjacentBusy: boolean;
    adjacentFailed: boolean;
    externalPreview: boolean;
    changes: readonly Change[];
    error?: VideoSettingsError | undefined;
    conflict?: Styles | undefined;
    content: Content;
    source?: Source | undefined;
    clip?: Clip | undefined;
    inputVersion: number;
    /** Changes only after the Host accepts a reset, never when it is merely requested. */
    resetVersion: number;
    previewInputVersion?: number | undefined;
    planInspection?: PlanInspection | undefined;
    inspectionVersion?: number | undefined;
    inspecting?: boolean | undefined;
}
/** Global pages may reuse unbound legacy preview drafts, never a task's draft. */
export declare const isGlobalDefaultDraft: (draft: Draft | undefined) => draft is Draft;
/**
 * Keeps async responses tied to the member, selected object and current preview input.
 * No retry here can duplicate a save or render; callers explicitly retry after readback.
 */
export declare class VideoSettingsController {
    private readonly call;
    readonly state: import("@deepseek-ai/dsh-client-store").SnapshotStore<VideoSettingsView>;
    private generation;
    private readSequence;
    private readController;
    private refreshRead;
    private metadataSelection;
    private readonly resourceReads;
    private previewSequence;
    private previewController;
    private inspectionSequence;
    private readonly drafts;
    private contextSessionId;
    private contextQueue;
    private mutation;
    private uncertainDraftId;
    /** @param call - generated, identity-guarded Host operation. */
    constructor(call: VideoSettingsCall);
    /** Clear all projections on logout, member replacement or plugin disposal. */
    invalidate(): void;
    /** Drop pending page reads and inspections when their settings page closes. */
    cancelReads(): void;
    private cancelPreview;
    private cancelMetadataRead;
    /** Only metadata waits are bounded. Abort propagates even when a transport never settles. */
    private readMetadata;
    /** Same-key reads share one request. Closing the page cancels its pending metadata only. */
    refresh(sessionId?: string, followConversation?: boolean, defaultsOnly?: boolean): Promise<void>;
    private refreshMetadata;
    /** Resource reads never replace the selected draft or its local edits. */
    loadResources(projection?: 'fonts' | 'capabilities'): Promise<boolean>;
    /** Select a retained draft in its global or task namespace, or create exactly one draft. */
    select(target: Target, contextSessionId?: string, defaultsOnly?: boolean): Promise<void>;
    private rememberDraft;
    /** Project each ratio from its own retained Host draft or the matching saved default. */
    subtitleStyles(): SubtitleRatioWorkspace['drafts'] | undefined;
    /** Each cover schematic uses that target's retained draft, then its saved style. */
    coverStyle(target: Extract<Target, {
        kind: 'cover';
    }>): CoverStyle | undefined;
    /** Include queued writes before their busy state reaches React. */
    hasPendingOperation(): boolean;
    hasUnsavedDrafts(): boolean;
    /** Open an existing affected plan by its Host-owned id without creating a draft. */
    selectGenerationDraft(draftId: string): Promise<void>;
    /** @param patch - one field or nested subset, merged by the Host. */
    patch(patch: StylePatch | ((style: Style) => StylePatch)): Promise<void>;
    /** Restore only the selected draft, without changing any saved defaults. */
    reset(): Promise<void>;
    /** @param targets - exact destinations chosen by the user, never inferred platforms. */
    copy(targets: Target[]): Promise<void>;
    /** @param content - sample text only; never part of a defaults write. */
    setContent(content: Content): void;
    /** @param source - Host-bound selected media or a catalogued sample. */
    setSource(source: Source): void;
    /** A preview-only selection invalidates old media without changing defaults. */
    setClip(clip: Clip | undefined): void;
    /** Preview is independently sequenced even when the draft version has not changed. */
    preview(): Promise<void>;
    private previewAdjacent;
    /** Save only the selected draft against its original defaults revision. */
    saveDefault(): Promise<void>;
    /** Apply the exact queued draft to the existing task, without creating work. */
    applyTask(): Promise<void>;
    /** Array edits use the latest accepted plan so queued shot changes cannot overwrite siblings. */
    updatePlan(change: (plan: GenerationPlan) => Partial<GenerationPlan>): Promise<void>;
    /** Inspect the latest granted plan without submitting generation or using a key. */
    inspectPlan(): Promise<void>;
    /** Explicit open/close stay ordered; automatic sync must still own the binding at dequeue. */
    bindContext(sessionId: string, clear?: boolean, automatic?: boolean): Promise<boolean>;
    private bindContextNow;
    private fail;
    /** Keep accepted writes in order; construct each request with the last accepted version. */
    private execute;
    /** Reads and previews wait through any writes accepted while an earlier write was pending. */
    private waitForMutations;
    private executeNow;
}
//# sourceMappingURL=controller.d.ts.map