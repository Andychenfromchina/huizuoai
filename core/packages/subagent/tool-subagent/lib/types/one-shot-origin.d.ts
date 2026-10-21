import type { Context } from '@deepseek-ai/cordis';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { type OneShotSubagentToolOrigin } from '@deepseek-ai/dsh-llm';
declare module '@deepseek-ai/cordis' {
    interface Events {
        /**
         * Host returns a guard bound to the exact membership owner at admission.
         * @mode bail
         * @param origin - original pending tool and parent turn facts.
         */
        'subagent/one-shot-admission'(origin: OneShotSubagentToolOrigin): (() => void) | undefined;
    }
}
/**
 * Capture a native or PTC cause from one guarded asynchronous observation.
 * @param ctx - native tool context with optional query and boundary services.
 * @param exec - original pending tool execution.
 * @returns an opaque admission, absent without the required native observations.
 */
export declare function captureOneShotToolOrigin(ctx: Context, exec: ToolExecution): Promise<object | undefined>;
//# sourceMappingURL=one-shot-origin.d.ts.map