import type { DialoguePlan, SemanticSelectionContext, WorkWord } from './types.ts';
/** Review changes text only. Original ASR words, boundaries and uncertainty remain evidence. */
export declare function compileDialoguePlan(plan: DialoguePlan, context: Pick<SemanticSelectionContext, 'task' | 'operationId' | 'sourceSha256' | 'wavSha256'>, words: WorkWord[]): {
    wordIndex: number;
    text: string;
}[];
//# sourceMappingURL=dialogue.d.ts.map