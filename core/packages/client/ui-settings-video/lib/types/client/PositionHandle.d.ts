/** A normalized visible-box center on the actual media canvas. */
export interface Position {
    readonly x: number;
    readonly y: number;
}
/**
 * Convert a pointer movement measured on the displayed media into fractions.
 * @param point - initial center, pointer displacement, and displayed canvas size.
 * @returns the clamped center, or undefined for a non-rendered canvas.
 */
export declare function movedPosition(point: Position, dx: number, dy: number, width: number, height: number): Position | undefined;
/**
 * Commit only completed drags or keyboard moves; canceled drags preserve the draft.
 * @param props - the owner supplies a key matching the target and draft version.
 * @returns an accessible guide over the actual media canvas.
 */
export declare function PositionHandle({ position, label, disabled, onCommit }: {
    position: Position;
    label: string;
    disabled: boolean;
    onCommit: (position: Position) => void;
}): import("react").JSX.Element;
//# sourceMappingURL=PositionHandle.d.ts.map