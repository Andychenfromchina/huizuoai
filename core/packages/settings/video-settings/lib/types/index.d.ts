/** Official Remote service and existing model-tool consumers for video preferences. */
import type { Context } from '@deepseek-ai/cordis';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { VideoSettingsEngine } from './engine.ts';
import type { VideoSettingsBindings, BoundVideoExecution, NamedGenerationPreparation } from './engine.ts';
import type { VideoSettingsRequest, VideoSettingsResponse, VideoWorksRequest, VideoWorksResponse, VideoWorkActionRequest, RenderReceipt, GenerationPreparationRequest, JsonValue, WorkWord } from './types.ts';
import type { RunReportSelector, RunReportEnvelope, RunReportStopRequest, RunReportStopResult, RunReportAccountRequest, RunReportRegenerateRequest, RunReportRegenerateResult } from './types.ts';
export type * from './types.ts';
export { profileVideoRequest, recordPerformance, videoCorrelationId, validVideoTrace } from './performance.ts';
export type { VideoSettingsBindings } from './engine.ts';
declare module '@deepseek-ai/cordis' {
    interface Context {
        videoSettings: VideoSettingsService;
        videoSettingsBindings: VideoSettingsBindings;
    }
}
/** A single member-bound implementation backs settings UI and existing conversations. */
export declare class VideoSettingsService extends TypertRemoteService {
    static inject: string[];
    private readonly engine;
    constructor(ctx: Context);
    /** Queue capture retains the current member and settings revision; never Remote-configurable. */
    captureGenerationQueuePolicy(...args: Parameters<VideoSettingsEngine['captureGenerationQueuePolicy']>): ReturnType<VideoSettingsEngine['captureGenerationQueuePolicy']>;
    /** Fresh current-member queue preference; private Host method, never a Remote endpoint. */
    readGenerationConcurrency(): ReturnType<VideoSettingsEngine['readGenerationConcurrency']>;
    /** Host-only current-member draft impact; no Remote method. */
    readGenerationPlanImpact(configId: string, captured: {
        accountOwner: unknown;
        assertCurrent(): void;
    }): ReturnType<VideoSettingsEngine['readGenerationPlanImpact']>;
    /** Execute one current-member operation through the generated Remote namespace. */
    call(request: VideoSettingsRequest, signal: AbortSignal): Promise<VideoSettingsResponse>;
    /** Exact owned journal projection; no model-tool registration or task activation. */
    readRunReport(request: RunReportSelector, signal: AbortSignal): Promise<RunReportEnvelope[]>;
    /** Trusted UI endpoint; intentionally absent from model tools. */
    stopRunReport(request: RunReportStopRequest, signal: AbortSignal): Promise<RunReportStopResult>;
    /** Fixed UI action; never a model tool. */
    regenerateRunReport(request: RunReportRegenerateRequest, signal: AbortSignal): Promise<RunReportRegenerateResult>;
    /** Explicit UI-only account read; no model tool and no automatic subscription. */
    readRunReportAccount(request: RunReportAccountRequest, signal: AbortSignal): Promise<JsonValue>;
    /** Private Host completion retains the original session and live work authority. */
    renderGenerationPostprocess(request: Extract<VideoSettingsRequest, {
        action: 'render';
    }>, caller: {
        sessionId: string;
    }, control: {
        signal?: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<VideoSettingsResponse>;
    /** Existing Ark tool only: its real execution supplies the human source and call identity. */
    prepareGeneration(args: Omit<GenerationPreparationRequest, 'task' | 'operationId'> | Omit<NamedGenerationPreparation, 'task' | 'operationId'>, exec: ToolExecution, control: {
        readHuman: () => unknown;
        rightsRoot?: string;
    }): Promise<JsonValue>;
    /** Work service supplies the stored version and its live grant lease. */
    repairWork(request: Extract<VideoWorkActionRequest, {
        action: 'repair' | 'reviseSubtitle';
    }>, bound: BoundVideoExecution, caller: {
        sessionId: string;
    } | undefined, control: {
        signal?: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<RenderReceipt>;
    /** Safe word indices are read from the same stored inputs used by subtitle revision. */
    proofreadWork(bound: BoundVideoExecution, caller: {
        sessionId: string;
    } | undefined, control: {
        signal?: AbortSignal;
        assertCurrent(): Promise<void>;
    }): Promise<{
        sourceSha256: string;
        transcriptSha256s: string[];
        words: WorkWord[];
    }>;
    /** Host-only exact working-source authority; deliberately not a Remote method. */
    assertReportSource(...args: Parameters<VideoSettingsEngine['assertReportSource']>): ReturnType<VideoSettingsEngine['assertReportSource']>;
    private workCall;
    /** Library and conversation consumers share the same ledger and authority checks. */
    works(request: VideoWorksRequest, signal: AbortSignal): Promise<VideoWorksResponse>;
}
export default VideoSettingsService;
//# sourceMappingURL=index.d.ts.map