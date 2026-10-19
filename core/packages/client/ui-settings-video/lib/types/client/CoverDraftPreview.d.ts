import type { Content, CoverStyle, FontInfo, Orientation } from '@deepseek-ai/dsh-video-settings/types';
import type { VideoSettingsProps } from './VideoSettings.tsx';
export declare function CoverDraftPreview({ current, adjacent, content, fonts, portraitSrc, t, currentOrientation, guides, onGuidesChange, busy }: {
    current: CoverStyle;
    adjacent: CoverStyle | undefined;
    content: Content;
    fonts: readonly FontInfo[];
    portraitSrc: string;
    t: VideoSettingsProps['t'];
    currentOrientation: Orientation;
    guides: boolean;
    onGuidesChange: (enabled: boolean) => void;
    busy: boolean;
}): import("react").JSX.Element;
//# sourceMappingURL=CoverDraftPreview.d.ts.map