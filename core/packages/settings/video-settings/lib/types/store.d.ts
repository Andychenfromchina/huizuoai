import type { GenerationCostPolicyInput, Draft, JsonValue, RenderReceipt, RenderSnapshot, Style, Styles, TaskRef } from './types.ts';
export interface TaskVersion {
    operationId?: string;
    reservationId?: string;
    workId?: string;
    requestDigest?: string;
    inputAuthorityRevision?: number;
    inputUploadBindings?: JsonValue;
    inputAuthorityDependencies?: JsonValue;
    version: number;
    snapshotId: string;
    snapshotSha256: string;
    requestSha256: string;
    outputRoot: string;
    status: 'FROZEN' | 'RENDERED' | 'FAILED';
    receipt?: RenderReceipt;
}
export interface RenderAttempt {
    inputDigest: string;
    inputRevision: string;
    sourceDigest: string;
    phase: 'CLAIMED' | 'REJECTED_BEFORE_MEDIA' | 'EFFECTS_POSSIBLE';
}
export interface TaskState {
    renderOperations?: Record<string, {
        revision: number;
        attempts: RenderAttempt[];
    }>;
    task: TaskRef;
    overrides: Record<string, Style>;
    versions: TaskVersion[];
    createdDefaults?: {
        revision: string;
        styles: Styles;
        unselectedFontTargets?: string[];
    };
    /** Prospective defaults adopted for a verified unexecuted or completed local legacy task; never historical creation settings. */
    adoptedDefaults?: {
        revision: string;
        styles: Styles;
        adoptedAt: number;
    };
    /** Only a Host tool execution can register the session's initial local task. */
    issued?: {
        callId: string;
        cwd: string;
    };
}
export interface StoredSource {
    sessionId: string;
    path: string;
    sha256: string;
    kind: 'image' | 'video' | 'audio';
    receiptId?: string;
    scope?: 'session' | 'member-default-audio';
}
export interface GenerationGovernance {
    schema_version: 'ark-generation-governance.v1';
    migration_complete: true;
    external_paid_generation_enabled: boolean;
    require_explicit_paid_generation_approval: true;
    allow_automatic_paid_retry: false;
}
export interface VideoSettingsState {
    schemaVersion: 1;
    /** Absent in legacy documents; an execution must retain its original revision. */
    authorityRevision?: number;
    /** Per-dependency stamps survive deletion, so an old execution cannot regain authority through ABA. */
    authorityGenerations?: Record<string, number>;
    /** Optional in legacy state; the default is always-confirm without a write. */
    costPolicy?: GenerationCostPolicyInput & {
        revision: string;
    };
    /** Retained historical data only; no reader, authority projection or execution consumer. */
    taskDefaults?: unknown;
    /** Private Host migration in the same member document; never Remote-configurable. */
    generationGovernance?: GenerationGovernance;
    /** Member queue preference; unknown provider capacity still limits execution to one. */
    generationConcurrency?: {
        maxConcurrent: number;
        revision: string;
    };
    defaultsRevision: string;
    styles: Styles;
    /** Present only when this store created the defaults; saved targets are removed, never inferred from font IDs. */
    unselectedFontTargets?: string[];
    drafts: Record<string, Draft>;
    draftBindings: Record<string, string>;
    /** Session authorization outlives the current selection; absent only in older v1 documents. */
    draftGrants?: Record<string, string[]>;
    tasks: Record<string, TaskState>;
    sources: Record<string, StoredSource>;
}
type AssertCurrent = () => void;
type DependencyScope = {
    expected?: JsonValue;
};
/** Storage errors contain no local paths or underlying filesystem messages. */
export declare class VideoSettingsStoreError extends Error {
    readonly field?: string | undefined;
    readonly code: string;
    constructor(code: string, field?: string | undefined);
}
export declare function validGenerationCostPolicy(value: unknown): value is GenerationCostPolicyInput;
export declare function memberGenerationCostPolicy(state: VideoSettingsState): GenerationCostPolicyInput & {
    revision: string;
};
export declare function validGenerationConcurrency(value: unknown): value is number;
export declare function memberGenerationConcurrency(state: VideoSettingsState): {
    maxConcurrent: number;
    revision: string;
};
export declare function validGenerationGovernance(value: unknown): value is GenerationGovernance;
/** One file per verified member; callers never supply a path or a credential. */
export declare class VideoSettingsStore {
    readonly root: string;
    private lastRead;
    constructor(root: string);
    /** Host-only path for owned preview runs and immutable snapshots. */
    memberRoot(ownerKey: string): string;
    /** Host-only capture; its returned check is synchronous for atomic-write's final callback. */
    captureAuthority(ownerKey: string, assertCurrent: AssertCurrent, expectedRevision?: number, dependencyScope?: DependencyScope): Promise<{
        revision: number;
        check: AssertCurrent;
        retainDependency(key: string): void;
        readonly dependencies: JsonValue;
    }>;
    private directory;
    private prepare;
    private readBytes;
    private load;
    private bytes;
    private locked;
    private commit;
    read(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState>;
    /** Read-only authority view; every call still validates and reads the complete physical document. */
    readAuthority(ownerKey: string, assertCurrent: AssertCurrent): Promise<VideoSettingsState>;
    update<T>(ownerKey: string, assertCurrent: AssertCurrent, change: (state: VideoSettingsState) => T | Promise<T>): Promise<T>;
    /** Read an existing immutable member snapshot; missing evidence is never replaced with defaults. */
    readSnapshot(ownerKey: string, assertCurrent: AssertCurrent, entry: TaskVersion, task: TaskRef): Promise<RenderSnapshot | undefined>;
    /** Same snapshot id is idempotent only for identical bytes; the result hash is the file hash. */
    writeSnapshot(ownerKey: string, assertCurrent: AssertCurrent, id: string, snapshot: RenderSnapshot): Promise<{
        path: string;
        sha256: string;
    }>;
}
export {};
//# sourceMappingURL=store.d.ts.map