import type { SessionFormatArtifact, SessionFormatHeader, SessionFormatEvent, SessionFormatMigrationContext } from '@deepseek-ai/dsh-session-format';
export { releasedV4SessionFormatCodec } from '@deepseek-ai/dsh-session-format-v3-to-v4';
/** Validate V5 ownership and metadata without inferring any missing account owner. */
export declare function assertReleasedV5Header(header: unknown): asserts header is SessionFormatHeader;
/** V5 uses the existing compact-row framing and immutable-generation encoder. */
export declare const releasedV5SessionFormatCodec: Readonly<{
    version: number;
    decodeHeader(value: unknown): {
        version: number;
        id: string;
        createdAt: number;
        cwd?: string;
        parentSession?: string;
        isSeeded: boolean;
        origin?: "subagent";
        delegationDepth: number;
        agentPreset?: string;
    };
    createDecoder(value: unknown, recovery: import("@deepseek-ai/dsh-session-format").SessionFormatRecovery): {
        header: {
            version: number;
            id: string;
            createdAt: number;
            cwd?: string;
            parentSession?: string;
            isSeeded: boolean;
            origin?: "subagent";
            delegationDepth: number;
            agentPreset?: string;
        };
        decodeRow(row: unknown, context: import("@deepseek-ai/dsh-session-format").SessionFormatMigrationContext): void;
        headerInheritedEventCount?: number;
        finish(context: import("@deepseek-ai/dsh-session-format").SessionFormatMigrationContext): number;
    };
    encodeHeader(header: SessionFormatHeader, inheritedEventCount: number): {
        version: number;
        accountOwner?: import("@deepseek-ai/dsh-session-format").SessionFormatJsonValue;
    };
    encodeEvent: (event: SessionFormatEvent) => import("@deepseek-ai/dsh-session-format").SessionFormatJsonObject;
}>;
/**
 * Restore unchanged V4 relationships; delivery watermarks remain generation-scoped.
 * @param artifact - detached complete V5 artifact.
 * @param knownEventTypes - installed vocabulary, including ignorable local diagnostics.
 * @returns validated artifact; prior-generation delivery watermarks are never relabelled.
 */
export declare function restoreReleasedV5Artifact(artifact: SessionFormatArtifact, knownEventTypes: ReadonlySet<string>): SessionFormatArtifact;
/** Identity event conversion with per-artifact counters and exact inherited cut. */
export declare const sessionFormatV4ToV5: Readonly<{
    name: string;
    fromVersion: number;
    toVersion: number;
    migrateHeader(header: SessionFormatHeader): {
        version: number;
        id: string;
        createdAt: number;
        cwd?: string;
        parentSession?: string;
        isSeeded: boolean;
        origin?: "subagent";
        delegationDepth: number;
        agentPreset?: string;
    };
    validateTargetHeader: typeof assertReleasedV5Header;
    createStage(input: import("@deepseek-ai/dsh-session-format").SessionFormatMigrationStageInput): {
        transformEvent: (event: SessionFormatEvent, context: SessionFormatMigrationContext) => void;
        transformRun(run: import("@deepseek-ai/dsh-session-format").SessionFormatEventRun, context: SessionFormatMigrationContext): void;
        finish(): number;
        headerInheritedEventCount?: number;
    };
}>;
//# sourceMappingURL=index.d.ts.map