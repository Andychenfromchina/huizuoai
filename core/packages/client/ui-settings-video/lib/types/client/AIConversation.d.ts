import type { PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
declare module '@deepseek-ai/dsh-client-ui-slots' {
    interface SlotMap {
        /** Conversation bound by the video settings page to its retained session. */
        'settings.video.conversation': {
            kind: 'single';
            scope: 'session';
        };
    }
}
/** Framework-provided session and factory seats for the settings sidebar. */
export type AIConversationProps = PropsRuntime<'settings.video.conversation'> & PropsRenderFactories;
/**
 * Display a real retained session using the existing model, role and send flow.
 * @param props - framework session hooks and conversation factory renderer.
 * @returns the shared embedded conversation.
 */
export declare function AIConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }: AIConversationProps): import("react").ReactNode;
//# sourceMappingURL=AIConversation.d.ts.map