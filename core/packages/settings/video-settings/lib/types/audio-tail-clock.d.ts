/** Pure receipt arithmetic. Callers retain the existing authority, pin and QC checks. */
type Row = Record<string, unknown>;
/** Pinned consumer contracts, not producer adoption or a runtime allowlist. */
export declare function audioTailClockPolicy(identity: unknown): 'legacy' | 'eof-clock-v1' | 'dynamic-loudness-v1' | 'codec-peak-v1';
export declare function editingOutputAudio(requestValue: unknown): {
    pcm: boolean;
    codec: string;
    rate: number;
    channels?: number;
    width: number;
    label: string;
};
/** Source-copy is a distinct validated delivery operation, never an encoder fallback. */
export declare function verifySourceCopy(dataValue: unknown, requestValue: unknown): Row | undefined;
export declare function verifyAudioTailGraph(dataValue: unknown, requestValue: unknown, graphText: unknown, commands?: unknown): void;
export declare function editingSelectionFrames(value: unknown, fps: number, first: number, last: number): number[][];
export declare function verifyAudioTailClock(dataValue: unknown, requestValue: unknown, boundAnalysisSamples?: number): number;
export {};
//# sourceMappingURL=audio-tail-clock.d.ts.map