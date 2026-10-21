import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { UiWorkspace } from '@deepseek-ai/dsh-client-ui-workspace/client';
type SessionId = Parameters<UiWorkspace['unarchiveSession']>[0];
/** Existing workspace restore callback supplied by the settings plugin. */
export type ArchivedSessionsInjected = {
    unarchive: (id: SessionId) => Promise<void>;
    /** Refresh Session metadata; the Workspace follow stream owns the archive list. */
    refreshMetadata: () => Promise<void>;
};
type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings'> & InjectFace<ArchivedSessionsInjected>;
/** Render the native archive list without changing the selected conversation. */
export declare function ArchivedSessionsSection({ useWorkspaces, useSessions, unarchive, refreshMetadata, t }: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=ArchivedSessionsSection.d.ts.map