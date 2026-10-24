import { type SkillRevision } from '@deepseek-ai/dsh-skill';
interface RuntimeReference {
    path: string;
    sha256: string;
}
/** One descriptor row after its inventory and configured-root checks. */
export interface RuntimeSkill {
    name: string;
    path: string;
    root: string;
    resolvedPath: string;
    revision: SkillRevision;
    references: RuntimeReference[];
}
/** Immutable descriptor subset retained for one provider lifecycle. */
export interface SkillRuntimeManifest {
    roots: ReadonlySet<string>;
    skills: ReadonlyMap<string, RuntimeSkill>;
    affectedNames: ReadonlyMap<string, readonly string[]>;
}
/**
 * Read the immutable execution subset and bind its rows to configured product roots.
 * @param path - explicitly configured existing desktop-runtime.json path.
 * @param configuredRoots - explicit provider roots, without implicit user or project roots.
 * @returns verified revision metadata, or undefined for a legacy descriptor without execution.
 */
export declare function readSkillRuntimeManifest(path: string, configuredRoots: readonly string[]): Promise<SkillRuntimeManifest | undefined>;
/**
 * Verify bytes used for one loaded product instruction and its explicit references.
 * @param skill - inventory-bound descriptor row.
 * @param path - canonical path of the instruction bytes actually parsed.
 * @param bodySha256 - digest of those exact bytes, before text decoding.
 */
export declare function verifyRuntimeSkill(skill: RuntimeSkill, path: string, bodySha256: string | undefined): Promise<void>;
export {};
//# sourceMappingURL=runtime-manifest.d.ts.map