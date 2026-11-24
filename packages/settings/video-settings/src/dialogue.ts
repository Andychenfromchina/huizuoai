import type { DialoguePlan, SemanticSelectionContext, SemanticSelectionPlan } from './types.ts'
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
  ranges?: SemanticSelectionPlan['ranges']): {wordIndex:number;text:string}[] {
  return checkDialoguePlan(plan, context, words, ranges)
}
