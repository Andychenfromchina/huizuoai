/** Desktop installation admission and task inspection for the shared Web Host. */
import type { Context } from '@deepseek-ai/cordis';
interface GenerationActivity {
    hasActiveWork(): boolean;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        arkGenerationResume: GenerationActivity;
    }
    interface Events {
        'membership-session/display-updated'(event: {
            revision: number;
        }): void;
    }
}
/** Capture the durable collection service; a missing or replaced service cannot prove idle. */
export declare function captureDesktopArkActivity(ctx: Context): () => boolean;
/**
 * Whether stopping the Host now would interrupt work: a generating or tool-running
 * agent (including subagents and turns waiting for approval), queued inbox
 * messages, or a running or stopping background job.
 * @param liveAgents - Current agent roster.
 * @param jobs - Job registry queried for the global roster and each agent's own jobs.
 * @returns true when any of those conditions holds.
 */
export declare function hasDesktopActiveTasks(liveAgents: ReturnType<Context['agents']['list']>, jobs: Context['jobs']): boolean;
/** Only trusted desktop lifecycle events may request original-run restoration. */
export type OriginalResumeCause = 'normal-ready' | 'membership-ready' | 'wake';
export interface DesktopUpdateTaskControl {
    (action: 'inspect' | 'lock' | 'unlock'): Promise<boolean>;
    resumeOriginalRuns(cause: OriginalResumeCause): Promise<void>;
}
/**
 * One admission fence covers API requests and original-run selection through job registration.
 * The app service must check its admission before dispatch as well as after awaited selection.
 * A lock drains admitted calls; wake requests received while locked stay pending until unlock.
 */
export declare function installDesktopUpdateTaskControl(ctx: Context, options?: {
    resumeEnabled?: boolean;
    assertCurrent?(): void;
}): DesktopUpdateTaskControl;
export {};
//# sourceMappingURL=update-tasks.d.ts.map