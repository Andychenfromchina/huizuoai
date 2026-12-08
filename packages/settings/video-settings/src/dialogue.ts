import type { DialoguePlan, SubtitleCueEdit, SemanticSelectionContext, SemanticSelectionPlan } from './types.ts'
import { checkDialoguePlan } from './selection-plan-contract.js'
export { contextCorrectionApplies } from './selection-plan-contract.js'

/** Host cover/evidence fields stay on its plan, outside the renderer dialogue protocol. */
export function projectDialoguePlan(plan: SemanticSelectionPlan | undefined): SemanticSelectionPlan | undefined {
  if (!plan?.dialogue) return undefined
  const { attemptId, transcriptSha256, ranges, reason, dialogue } = plan
  return { attemptId, transcriptSha256, ranges, reason, dialogue }
}

export const CONTEXT_CORRECTION_LIMIT = 8
/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
export function compileDialoguePlan(plan: DialoguePlan, context: Pick<SemanticSelectionContext,
  'task' | 'operationId' | 'sourceSha256' | 'wavSha256'>, words: Parameters<typeof checkDialoguePlan>[2],
ranges?: SemanticSelectionPlan['ranges']): { wordIndex:number;text:string }[] {
  return checkDialoguePlan(plan, context, words, ranges)
}

export type TimedCue = { text: string
  start: number
  end: number
  layers?: unknown
  display: { sourceIndices: number[]; text: string; layers?: unknown } }

/** Keep whole untouched cues and replace covered ones on their original edited clock.
 * An empty display keeps the auditable raw words/times and renders transparent. */
export function projectSubtitleCueEdits(cues: TimedCue[], words: { word: string; start: number; end: number }[],
  sourceIndices: number[], edits: SubtitleCueEdit[], maxChars: number): TimedCue[] {
  const wordCount = (cue: { display?: TimedCue['display'] }) => cue.display?.sourceIndices.length ?? 0
  const starts = new Map<number, TimedCue>()
  const layered = new Set<number>()
  let offset = 0
  for (const cue of cues) {
    const count = wordCount(cue)
    if (!count) throw Object.assign(Error('SUBTITLE_CUE_TIMELINE_INVALID'), { code:'SUBTITLE_CUE_TIMELINE_INVALID' })
    starts.set(offset, cue)
    if (cue.layers !== undefined) for (let i = offset; i < offset + count; i++) layered.add(i)
    offset += count
  }
  if (offset !== words.length || sourceIndices.length !== words.length)
    throw Object.assign(Error('SUBTITLE_CUE_TIMELINE_INVALID'), { code:'SUBTITLE_CUE_TIMELINE_INVALID' })
  const result: TimedCue[] = []
  let cursor = 0, next = 0
  while (cursor < words.length) {
    const edit = edits[next]
    if (edit?.wordIndex === cursor) {
      const end = edit.endWordIndex
      if (!Number.isSafeInteger(end) || end < cursor || end >= words.length || typeof edit.text !== 'string'
        || (edit.text !== '' && !edit.text.trim()) || /[\u0000-\u001f\u007f]/u.test(edit.text) || Array.from(edit.text).length > maxChars)
        throw Object.assign(Error('INVALID_SUBTITLE_CUE_EDIT'), { code:'INVALID_SUBTITLE_CUE_EDIT' })
      const first = words[cursor], last = words[end]
      if (!first || !last) throw Object.assign(Error('SUBTITLE_CUE_TIMELINE_INVALID'), { code:'SUBTITLE_CUE_TIMELINE_INVALID' })
      const range = words.slice(cursor, end + 1)
      if (range.some((_, i) => layered.has(cursor + i))) throw Object.assign(Error('SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN'), { code:'SUBTITLE_MULTITRACK_REQUIRES_FULL_PLAN' })
      result.push({ text:range.map(word => word.word).join(''), start:first.start, end:last.end,
        display:{ sourceIndices:sourceIndices.slice(cursor, end + 1), text:edit.text } })
      cursor = end + 1
      next++
    } else {
      const cue = starts.get(cursor)
      if (!cue || edit && edit.wordIndex < cursor + wordCount(cue))
        throw Object.assign(Error('SUBTITLE_CUE_RANGE_INCOMPLETE'), { code:'SUBTITLE_CUE_RANGE_INCOMPLETE' })
      result.push(cue)
      cursor += wordCount(cue)
    }
  }
  if (next !== edits.length) throw Object.assign(Error('INVALID_SUBTITLE_CUE_EDIT'), { code:'INVALID_SUBTITLE_CUE_EDIT' })
  return result
}
