/** Display aliases only: Host font identities, availability and glyph evidence stay intact. */
import type { FontInfo } from '@deepseek-ai/dsh-video-settings/types';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
/** Localize known names; preserve a supplied label for an unfamiliar font family. */
export declare function fontDisplay(font: FontInfo, t: PropsLocale<'settings.video'>['t']): {
    family: string;
    label: string;
};
/** Curate display choices only; a saved special face remains selectable with its original ID. */
export declare function fontMenuOptions(fonts: readonly FontInfo[], selectedId: string, t: PropsLocale<'settings.video'>['t']): {
    value: string;
    label: string;
    disabled: boolean;
    group: string;
}[];
//# sourceMappingURL=font-labels.d.ts.map