import type { SemanticSelectionContext } from './types.ts'

export interface PlanRange {
  startSeconds: number
  endSeconds: number
}

export interface PlanWord {
  wordIndex: number
  startSeconds: number
  endSeconds: number
  text: string
}

export interface PlanRejection extends Error {
  code: string
  field: string
  expected: string
  hint: string
  retryable: true
  execution: { state: 'NOT_STARTED' | 'UNKNOWN' }
  planRejection: true
  planField: string
  planReason: string
  dialogueRejection?: true
  dialogueReason?: string
  details?: unknown
}

export const PLAN_LIMITS: {
  readonly ranges: number
  readonly reason: number
  readonly corrections: number
  readonly sentences: number
  readonly contextCorrections: number
}

type KeySet = { readonly required: readonly string[]; readonly optional: readonly string[] }

export const PLAN_KEYS: {
  readonly speechPlan: KeySet
  readonly visualPlan: KeySet
  readonly selectionSource: KeySet
  readonly dialogue: KeySet
  readonly correctionEvidence: KeySet
}

export function isPlanRejection(error: unknown): error is PlanRejection
export function planRejectionError(
  code: string,
  field: string,
  reason: string,
  options?: { expected?: string; hint?: string; details?: unknown; execution?: 'NOT_STARTED' | 'UNKNOWN' },
): PlanRejection
export function checkPlanKeys(value: unknown, keys: KeySet, label: string, code?: string): void
export function checkPlanRanges(ranges: unknown, options?: {
  durationSeconds?: number | undefined
  words?: PlanWord[] | null | undefined
  field?: string | undefined
  code?: string | undefined
}): void
export function visualFullSourceProjection(
  request: unknown,
  selected: unknown,
  plan: unknown,
): { clip: PlanRange; ranges: PlanRange[] } | undefined
export function checkDialoguePlan(
  plan: unknown,
  context: Pick<SemanticSelectionContext, 'task' | 'operationId' | 'sourceSha256' | 'wavSha256'>,
  words: PlanWord[],
  ranges?: PlanRange[],
): { wordIndex: number; text: string }[]
export function contextCorrectionApplies(original: string, replacement: string, context?: string): boolean
export function checkSelectionPlan(plan: unknown, options?: {
  attemptId?: string | undefined
  durationSeconds?: number | undefined
  words?: PlanWord[] | null | undefined
}): void
export function planSchemaDrift(schema: unknown, options?: { host?: boolean }): string[]

type IndexedText = { wordIndex: number; text: string }
type SubtitleLine = { wordIndex: number; endWordIndex: number; text: string }

export function reconcileSubtitleCueWords(lines: SubtitleLine[], changes: IndexedText[], words: string[]): SubtitleLine[]
