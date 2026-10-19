import type { SubtitleRatio, Canvas, Change, Style, Styles, Target } from './types.ts';
export declare const SUBTITLE_CANVASES: Readonly<Record<SubtitleRatio, Canvas>>;
export declare const DEFAULT_PLATFORMS: readonly ["wechat_channels", "douyin", "kuaishou"];
/** Shared bounds of the current local renderer, not platform format requirements. */
export declare const STYLE_LIMITS: Readonly<{
    canvasMinWidth: 160;
    canvasMinHeight: 120;
    canvasSide: 4096;
    canvasPixels: 16777216;
    fontSizePx: 4096;
    strokePx: 128;
    lines: 8;
    subtitleChars: 120;
    lineSpacingPx: 1024;
}>;
export declare function validateTarget(value: unknown): Target;
export declare function targetKey(target: Target): string;
export declare function targetFromKey(key: string): Target;
/** Validate every field and return a detached copy, without substituting fonts or changing geometry. */
export declare function validateStyle(target: Target, value: unknown): Style;
/**
 * Built-in styles used for new settings, missing targets, and explicit draft resets.
 * @param target - Cover, subtitle, editing, or generation settings to initialize.
 * @returns A fresh style; saved member settings are not migrated.
 */
export declare function classicStyle(target: Target): Style;
export declare function createDefaultStyles(platforms?: readonly string[]): Styles;
export declare function validateStyles(value: unknown): Styles;
export declare function subtitleDefaults(styles: Styles): Styles;
/** A new platform uses the same classic structure without mutating the stored document. */
export declare function getStyle(styles: Styles, target: Target): Style;
export declare function setStyle(styles: Styles, target: Target, value: unknown): Styles;
export declare function patchStyle(target: Target, style: Style, patch: unknown): Style;
/** Copy only within the same module, retaining target canvas and normalized layout. */
export declare function copyStyle(sourceTarget: Target, source: Style, target: Target, destination: Style): Style;
/** Leaf-level changes, ordered by field path; undefined/non-JSON values are rejected. */
export declare function styleChanges(before: unknown, after: unknown): Change[];
/** Canonical JSON with lexically sorted keys; cycles, accessors and lossy JSON values are refused. */
export declare function canonicalJson(value: unknown): string;
export declare function cloneStyle<T>(value: T): T;
export declare function styleSha256(value: unknown): string;
//# sourceMappingURL=style.d.ts.map