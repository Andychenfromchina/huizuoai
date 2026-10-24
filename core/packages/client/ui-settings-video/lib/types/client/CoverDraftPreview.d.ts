import type { Content, CoverStyle, FontInfo, Orientation } from '@deepseek-ai/dsh-video-settings/types';
import type { VideoSettingsProps } from './VideoSettings.tsx';
type FontStatus = 'unknown' | 'loading' | 'ready' | 'error';
export declare function CoverDraftPreview({ current, adjacent, content, fonts, fontStatus, loadFonts, portraitSrc, t, currentOrientation, guides, onGuidesChange, busy }: {
    current: CoverStyle;
    adjacent: CoverStyle | undefined;
    content: Content;
    fonts: readonly FontInfo[];
    portraitSrc: string;
    fontStatus: FontStatus;
    loadFonts: () => Promise<void>;
    t: VideoSettingsProps['t'];
    currentOrientation: Orientation;
    guides: boolean;
    onGuidesChange: (enabled: boolean) => void;
    busy: boolean;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=CoverDraftPreview.d.ts.map