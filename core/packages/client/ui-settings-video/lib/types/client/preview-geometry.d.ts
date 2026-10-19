/** Project actual alpha bounds without estimating glyph dimensions. */
import type { Draft, Preview, StylePatch } from '@deepseek-ai/dsh-video-settings/types';
import type { Position } from './PositionHandle.tsx';
/** One measured visible text box normalized to its rendered canvas. */
export interface MeasuredBox {
    readonly role: 'title' | 'subtitle' | 'caption';
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
/** @param preview - actual measurements. @param seconds - clip time. @returns currently visible boxes. */
export declare function measuredBoxes(preview: Preview, seconds: number): MeasuredBox[];
/** @param draft - current style. @param box - measured bounds. @param next - requested center. @returns explicit position changes. */
export declare function positionPatch(draft: Draft, box: MeasuredBox, next: Position): StylePatch;
//# sourceMappingURL=preview-geometry.d.ts.map