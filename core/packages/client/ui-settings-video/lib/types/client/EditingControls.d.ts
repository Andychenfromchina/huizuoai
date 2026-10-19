import type { Style, StylePatch } from '@deepseek-ai/dsh-video-settings/types';
import type { zh } from './locales.ts';
/** The shared Style union owns the editing wire shape. */
type Editing = Extract<Style, {
    pace: string;
}>;
/** Global preferences contain reusable editing defaults, never per-work music. */
export declare function EditingControls({ value, disabled, t, onChange }: {
    value: Editing;
    disabled: boolean;
    t: (key: keyof typeof zh) => string;
    onChange: (patch: StylePatch | ((style: Style) => StylePatch)) => void;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=EditingControls.d.ts.map