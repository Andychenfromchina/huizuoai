import type { ReactNode } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { CoverStyle, CoverPatch, SubtitleStyle, SubtitlePatch, FontInfo } from '@deepseek-ai/dsh-video-settings/types';
type Copy = PropsLocale<'settings.video'>['t'];
interface Common {
    fontStatus?: 'unknown' | 'loading' | 'ready' | 'error' | undefined;
    onFontsOpen?: (() => void) | undefined;
    t: Copy;
    disabled: boolean;
    fonts: readonly FontInfo[];
    limits: Readonly<Record<string, number>>;
}
/** Edit one subtitle draft; the owner commits each patch through videoSettings.call. */
export declare function SubtitleControls({ value, onChange, t, fonts, disabled, limits, fontStatus, onFontsOpen }: Common & {
    value: SubtitleStyle;
    onChange: (patch: SubtitlePatch) => void;
}): import("react").JSX.Element;
/** Edit exactly one platform/orientation draft with explicit crop and overflow policy. */
export declare function CoverControls({ value, onChange, t, fonts, disabled, limits, fontStatus, onFontsOpen, titleContent, subtitleContent }: Common & {
    value: CoverStyle;
    onChange: (patch: CoverPatch) => void;
    titleContent?: ReactNode;
    subtitleContent?: ReactNode;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=StyleControls.d.ts.map