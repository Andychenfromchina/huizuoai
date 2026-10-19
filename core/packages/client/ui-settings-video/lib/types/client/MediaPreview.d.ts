import { type Position } from './PositionHandle.tsx';
/** Display data projected from a successful, version-checked renderer result. */
export interface PreviewMedia {
    readonly id: string;
    readonly src: string;
    readonly kind: 'image' | 'video';
    readonly width: number;
    readonly height: number;
    readonly caption: string;
}
/** Localized preview chrome; media captions remain owner-supplied content. */
export interface PreviewLabels {
    readonly title: string;
    readonly empty: string;
    readonly beforeLabel: string;
    readonly afterLabel: string;
    readonly before: string;
    readonly after: string;
    readonly thumbnail: string;
    readonly original: string;
    readonly fit: string;
    readonly guides: string;
    readonly failed: string;
    readonly chooseImage: string;
    readonly chooseVideo: string;
    readonly chooseMedia: string;
    readonly materialHint: string;
}
/**
 * Show actual preview output and an optional previous output for comparison.
 * @param props - owner-validated media URLs and explicit user file selection.
 * @returns media preview controls.
 */
export declare function MediaPreview({ media, before, labels, guides, guideInset, handles, onTimeChange, onGuidesChange, onPickFile, accept, busy, hideThumbnail, hideOriginal }: {
    media: PreviewMedia | undefined;
    before: PreviewMedia | undefined;
    labels: PreviewLabels;
    guides: boolean;
    guideInset: {
        top: number;
        right: number;
        bottom: number;
        left: number;
    } | undefined;
    handles?: readonly {
        key: string;
        position: Position;
        label: string;
        width: number;
        height: number;
        onCommit: (position: Position) => void;
    }[];
    onTimeChange?: (seconds: number) => void;
    onGuidesChange: (enabled: boolean) => void;
    onPickFile?: ((file: File) => void) | undefined;
    accept: 'image' | 'video' | 'both';
    busy: boolean;
    hideOriginal?: boolean;
    hideThumbnail?: boolean;
}): import("react").JSX.Element;
//# sourceMappingURL=MediaPreview.d.ts.map