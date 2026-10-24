import type { DialoguePlan, SemanticSelectionContext, SemanticSelectionPlan, WorkWord } from './types.ts'

const reject = (): never => { throw Object.assign(new Error('DIALOGUE_PLAN_INVALID'), { code: 'DIALOGUE_PLAN_INVALID' }) }
const fields = (value: unknown, keys: string[]): value is Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== [...keys].sort().join(',')) reject()
  return true
}
const text = (value: unknown, max: number): value is string => typeof value === 'string'
  && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value)

/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
export function compileDialoguePlan(plan: DialoguePlan, context: Pick<SemanticSelectionContext,
  'task' | 'operationId' | 'sourceSha256' | 'wavSha256'>, words: WorkWord[],
  ranges?: SemanticSelectionPlan['ranges']): {wordIndex:number;text:string}[] {
  fields(plan, ['task','operationId','sourceSha256','wavSha256','coordinateSystem','corrections','sentences',
    ...(plan && Object.hasOwn(plan,'coverage') ? ['coverage'] : [])])
  fields(plan.task, ['sessionId','taskId'])
  if (plan.task.sessionId !== context.task.sessionId || plan.task.taskId !== context.task.taskId
    || plan.operationId !== context.operationId || plan.sourceSha256 !== context.sourceSha256
    || plan.wavSha256 !== context.wavSha256 || plan.coordinateSystem !== 'SOURCE_WAV_ABSOLUTE_SECONDS'
    || !Array.isArray(plan.corrections) || plan.corrections.length > 1000
    || !Array.isArray(plan.sentences) || !plan.sentences.length || plan.sentences.length > 20000) reject()
  const coverage = plan.coverage === undefined ? 'all-words' : plan.coverage
  if (!['all-words','selected-ranges'].includes(coverage)) reject()
  let expected = words.map((_,index)=>index)
  if (coverage === 'selected-ranges') {
    if (!Array.isArray(ranges) || !ranges.length || ranges.length > 1000) reject()
    let end = 0
    for (const range of ranges!) {
      fields(range, ['startSeconds','endSeconds'])
      if (!Number.isFinite(range.startSeconds) || !Number.isFinite(range.endSeconds)
        || range.startSeconds < end || range.endSeconds <= range.startSeconds
        || words.some(w=>[range.startSeconds,range.endSeconds].some(edge=>w.startSeconds<edge && edge<w.endSeconds))) reject()
      end = range.endSeconds
    }
    expected = expected.filter(index=>ranges!.some(r=>r.startSeconds<=words[index]!.startSeconds && words[index]!.endSeconds<=r.endSeconds))
  }
  if (!expected.length) reject()
  let next = 0
  for (const sentence of plan.sentences) {
    fields(sentence, ['firstWordIndex','lastWordIndex'])
    if (!Number.isSafeInteger(sentence.firstWordIndex) || !Number.isSafeInteger(sentence.lastWordIndex)
      || sentence.firstWordIndex < 0 || sentence.lastWordIndex < sentence.firstWordIndex || sentence.lastWordIndex >= words.length) reject()
    for (let index=sentence.firstWordIndex; index<=sentence.lastWordIndex; index++)
      if (expected[next++] !== index) reject()
  }
  if (next !== expected.length) reject()
  const allowed = new Set(expected)
  const replacements: {wordIndex:number;text:string}[] = [], seen = new Set<number>()
  for (const change of plan.corrections) {
    fields(change, ['wordIndex','originalText','text','evidence'])
    fields(change.evidence, ['kind','note'])
    const index = change.wordIndex
    if (!Number.isSafeInteger(index) || !allowed.has(index) || seen.has(index)
      || change.originalText !== words[index]!.text || !text(change.text,120)
      || !text(change.evidence.note,1024)
      || !['AUDIO_REVIEW','USER_CONFIRMED','CONTEXT_ONLY'].includes(change.evidence.kind)) reject()
    seen.add(index)
    // Context alone is a suggestion, not proof of what the speaker said.
    if (change.evidence.kind !== 'CONTEXT_ONLY' && change.text !== change.originalText)
      replacements.push({wordIndex:index,text:change.text})
  }
  return replacements
}
