/** Register video styles in the native main panel and existing conversation system. */
import type { Context } from '@deepseek-ai/cordis';
declare module '@deepseek-ai/dsh-api-session-controller/client' {
    interface SessionReferenceSourceMap {
        videoSettings: unknown;
    }
}
/** Dependencies used by settings, file intake and the existing conversation factory. */
export declare const inject: string[];
/** @param ctx - client plugin context providing the generated Remote and UI services. */
export declare function apply(ctx: Context): void;
//# sourceMappingURL=index.d.ts.map