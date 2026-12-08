type Availability = { available: boolean; reason: string | null }

export declare function deriveAuthoredCueTimeline(input: {
  outputCues: readonly object[]
  authoredCues: readonly object[]
  sourceWords: readonly { wordIndex: number; text: string; start: number; end: number }[] | null
  segments: readonly object[] | null
  sourceFps: number
  evidenceReason?: string | undefined
}): {
  ok: true
  evidence: Availability
  words: {
    wordIndex: number
    sourceWordIndex: number | null
    text: string
    startSeconds: number
    endSeconds: number
    cutBefore: boolean
  }[]
  cues: {
    index: number
    start: number
    end: number
    text: string
    wordIndices: number[]
    split: Availability
  }[]
} | { ok: false; code: 'SUBTITLE_CUE_TIMELINE_INVALID'; cueIndex?: number }
