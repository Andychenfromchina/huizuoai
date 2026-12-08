export declare function sealedFrameRanges(segments: { sourceStartFrame: number; sourceEndFrame: number }[]): [number, number][] | null
export declare function deriveAuthoredCueWords(input: {
  cue: { start: number; end: number }
  authored: { start: number; end: number; text: string }
  sourceWords: { wordIndex: number; text: string; start: number; end: number }[]
  segments: object[]
  sourceFps: number
}):
  | {
    ok: true
    words: { wordIndex: number; text: string; startSeconds: number; endSeconds: number; cutBefore: boolean }[]
    segmentIndices: number[]
  }
  | { ok: false; reason: string }
export declare function reviseAuthoredCues(input: {
  cues: object[]
  replacements: object[]
  wordIndices: number[] | null
  sourceWords: { wordIndex: number; text: string; start: number; end: number }[] | null
  segments?: object[] | null
  sourceFps?: number
}): { ok: true; cues: object[] } | { ok: false; code: string }
