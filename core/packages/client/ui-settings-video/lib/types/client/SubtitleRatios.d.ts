import type { SubtitleStyle } from '@deepseek-ai/dsh-video-settings/types';
import type { VideoSettingsProps } from './VideoSettings.tsx';
export declare const SUBTITLE_RATIOS: readonly ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"];
export type SubtitleRatio = typeof SUBTITLE_RATIOS[number];
export interface SubtitleRatioWorkspace {
    selected: SubtitleRatio;
    drafts: Record<SubtitleRatio, {
        style: SubtitleStyle;
        dirty: boolean;
    }>;
    portraitSrc: string;
    fontFamily: string;
    select: (ratio: SubtitleRatio) => void;
    preview: () => void;
    previewAvailable?: boolean;
    /** Omit until the Host can save this exact ratio, revision and member scope. */
    saveDefault?: (ratio: SubtitleRatio) => Promise<void>;
}
export declare function SubtitleRatios({ workspace, text, disabled, onSelect, t }: {
    workspace: SubtitleRatioWorkspace;
    text: string;
    disabled: boolean;
    onSelect: (ratio: SubtitleRatio) => void;
    t: VideoSettingsProps['t'];
}): import("react").JSX.Element;
//# sourceMappingURL=SubtitleRatios.d.ts.map