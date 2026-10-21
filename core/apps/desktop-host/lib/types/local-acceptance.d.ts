/** Parse the private Desktop launch option before Host startup effects. */
/** Launch mode selected only by the trusted Electron argv entry. */
export type LocalAcceptanceMode = 'normal' | 'strict-local';
/**
 * Read the optional argv[10] entry without changing the preceding launch arguments.
 * @param argv - Complete Node process arguments supplied by the Desktop launcher.
 * @returns Normal mode when absent, or strict local acceptance for the exact literal.
 * @throws When an unknown, duplicate, or trailing argument follows argv[9].
 */
export declare function parseLocalAcceptanceMode(argv: readonly string[]): LocalAcceptanceMode;
/**
 * Match the mode to the launcher's fixed local acceptance paths without reading disk.
 * @param mode - Explicitly parsed launch mode; paths never select the mode.
 * @param paths - Desktop profile, workspace and resolved Harness home.
 * @param acceptanceRoot - Approved platform root, or undefined on unsupported platforms.
 * @throws When strict paths differ, or normal mode uses the acceptance directory.
 */
export declare function assertLocalAcceptancePaths(mode: LocalAcceptanceMode, paths: {
    projectDir: string | undefined;
    workspaceRoot: string | undefined;
    dshHome: string;
}, acceptanceRoot: string | undefined): void;
//# sourceMappingURL=local-acceptance.d.ts.map