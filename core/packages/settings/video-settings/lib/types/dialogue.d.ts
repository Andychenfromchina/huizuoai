import type { DialoguePlan, SemanticSelectionContext, SemanticSelectionPlan, WorkWord } from './types.ts';
/** Host cover/evidence fields stay on its plan, outside the renderer dialogue protocol. */
export declare function projectDialoguePlan(plan: SemanticSelectionPlan | undefined): SemanticSelectionPlan | undefined;
export declare const CONTEXT_CORRECTION_LIMIT = 8;
/** Context classification is the model's claim, never proof of listening or confirmation. */
export declare function contextCorrectionApplies(original: string, replacement: string, context?: string): boolean;
/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
export declare function compileDialoguePlan(plan: DialoguePlan, context: Pick<SemanticSelectionContext, 'task' | 'operationId' | 'sourceSha256' | 'wavSha256'>, words: WorkWord[], ranges?: SemanticSelectionPlan['ranges']): {
    wordIndex: number;
    text: string;
}[];
//# sourceMappingURL=dialogue.d.ts.map