import { type DesktopRuntimeFile } from './runtime-tree.ts';
/** One explicitly declared execution reference, relative to the runtime root. */
export interface DesktopSkillReference {
    readonly path: string;
    readonly sha256: string;
}
/** One product skill and the exact files contributing to its revision. */
export interface DesktopSkillRevision {
    readonly name: string;
    readonly path: string;
    readonly bodySha256: string;
    readonly referenceSetSha256: string;
    readonly interfaceVersion: string;
    readonly references: readonly DesktopSkillReference[];
}
/** Inputs supplied by the existing release assembly, never inferred from user documents. */
export interface DesktopExecutionInputs {
    readonly buildId: string;
    readonly sourceRevision: string;
    readonly patchIds: readonly string[];
    readonly rulesRevision: string;
    readonly toolInterfaceVersions: Readonly<Record<string, string>>;
    readonly skillRoots: readonly string[];
}
/** Build identity with the derived product skill file inventory. */
export interface DesktopRuntimeExecution extends DesktopExecutionInputs {
    readonly skillSetSha256: string;
    readonly skills: readonly DesktopSkillRevision[];
}
/**
 * Validate persisted execution fields against their recorded file inventory without reading file bodies.
 * @param value - Optional decoded descriptor field.
 * @param root - Runtime directory containing the descriptor.
 * @param files - Existing descriptor file inventory.
 * @returns Validated execution fields, or undefined for a legacy descriptor.
 */
export declare function readRuntimeExecution(value: unknown, root: string, files: readonly DesktopRuntimeFile[]): DesktopRuntimeExecution | undefined;
/**
 * Derive revisions only for immediate skill entries under the assembly's fixed product roots.
 * @param root - Existing runtime output root.
 * @param inputs - Explicit release inputs from the assembly.
 * @param files - Already hashed final runtime files.
 * @returns Execution fields bound to that file inventory.
 */
export declare function buildRuntimeExecution(root: string, inputs: DesktopExecutionInputs, files: readonly DesktopRuntimeFile[]): DesktopRuntimeExecution;
//# sourceMappingURL=runtime-execution.d.ts.map