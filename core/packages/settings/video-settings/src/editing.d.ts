/** Editable preferences and generation plans; no execution or provider calls. */
import type { EditingPreferences, GenerationPlan } from './types.ts';
export declare function classicEditing(): EditingPreferences;
export declare function validateEditing(value: unknown): EditingPreferences;
export declare function classicGeneration(): GenerationPlan;
/** Field validity is independent from current capability/readiness inspection. */
export declare function validateGeneration(value: unknown): GenerationPlan;
/** Changing a discriminant starts a new branch; partial updates keep other fields. */
export declare function patchPreferences<T>(before: T, patch: unknown, validate: (value: unknown) => T): T;
//# sourceMappingURL=editing.d.ts.map