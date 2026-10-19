import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client';
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { PreviewMedia } from './MediaPreview.tsx';
/** Only the recorded identities are used to request a verified preview. */
export interface RecordedPreview {
    ownerEpoch: string;
    draftId: string;
    version: number;
    previewId: string;
}
/** Tool presentation never writes settings or sends a conversation turn. */
export interface ResultInjected {
    loadRecordedPreview: (ref: RecordedPreview) => Promise<PreviewMedia>;
    onSettled: () => void;
}
type Props = ToolCallViewProps & PropsLocale<'settings.video'> & InjectFace<ResultInjected>;
/** @param raw - persisted tool text. @param allowSuccess - whether the phase and outer envelope permit success. @returns validated presentation fields or no projection. */
export declare function resultFields(raw: string, allowSuccess?: boolean): {
    ok: boolean;
    action: string;
    errorText: string | undefined;
    dirty: unknown;
    target: string | undefined;
    scope: string | undefined;
    changes: {
        path: string;
        before: string;
        after: string;
    }[];
    ref: RecordedPreview | undefined;
} | undefined;
/** @param props - recorded call phases and framework-provided services. @returns the real operation result card. */
export declare function VideoSettingsResult(props: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=VideoSettingsResult.d.ts.map