export interface PlanRange {startSeconds: number; endSeconds: number}
export interface PlanWord {wordIndex: number; startSeconds: number; endSeconds: number; text: string}
export interface PlanRejection extends Error {
  code: string;
  field: string;
  expected: string;
  hint: string;
  retryable: true;
  execution: {state: 'NOT_STARTED' | 'UNKNOWN'};
  planRejection: true;
  planField: string;
  planReason: string;
  dialogueRejection?: true;
  dialogueReason?: string;
  details?: unknown;
}
export const PLAN_LIMITS: {readonly ranges: number; readonly reason: number; readonly corrections: number; readonly sentences: number; readonly contextCorrections: number};
export const PLAN_KEYS: {
  readonly speechPlan: {readonly required: readonly string[]; readonly optional: readonly string[]};
  readonly visualPlan: {readonly required: readonly string[]; readonly optional: readonly string[]};
  readonly selectionSource: {readonly required: readonly string[]; readonly optional: readonly string[]};
  readonly dialogue: {readonly required: readonly string[]; readonly optional: readonly string[]};
  readonly correctionEvidence: {readonly required: readonly string[]; readonly optional: readonly string[]};
};
export function isPlanRejection(error: unknown): error is PlanRejection;
export function planRejectionError(code: string, field: string, reason: string, options?: {
  expected?: string; hint?: string; details?: unknown; execution?: 'NOT_STARTED' | 'UNKNOWN';
}): PlanRejection;
export function checkPlanKeys(value: unknown, keys: {required: readonly string[]; optional: readonly string[]}, label: string, code?: string): void;
export function checkPlanRanges(ranges: unknown, options?: {durationSeconds?: number | undefined; words?: PlanWord[] | null | undefined; field?: string | undefined; code?: string | undefined}): void;
export function visualFullSourceProjection(request: unknown, selected: unknown, plan: unknown): {clip: PlanRange; ranges: PlanRange[]} | undefined;
export function checkDialoguePlan(plan: any, context: any, words: PlanWord[], ranges?: PlanRange[] | undefined): {wordIndex: number; text: string}[];
export function contextCorrectionApplies(original: string, replacement: string, context?: string): boolean;
export function checkSelectionPlan(plan: any, options?: {attemptId?: string | undefined; durationSeconds?: number | undefined; words?: PlanWord[] | null | undefined}): void;
export function planSchemaDrift(schema: unknown, options?: {host?: boolean}): string[];
export function reconcileSubtitleCueWords(lines: {wordIndex:number;endWordIndex:number;text:string}[],
  changes: {wordIndex:number;text:string}[], words: string[]): {wordIndex:number;endWordIndex:number;text:string}[];
