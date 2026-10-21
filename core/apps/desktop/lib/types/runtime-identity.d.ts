/** A file read at this launch, or an explicit unavailable result. */
export declare function runtimeFileIdentity(path: string): {
    path: string;
    bytes: number;
    sha256: string;
    unavailable?: never;
} | {
    path: string;
    unavailable: string;
    bytes?: never;
    sha256?: never;
};
/**
 * Describe independently read entries without claiming a package signature or running-plugin acceptance.
 * @param mainPath - Main module selected by Electron, including an ASAR path when packaged.
 * @param hostPath - Exact child entry passed to spawn.
 * @param root - Existing runtime descriptor directory.
 * @param hostPid - Spawned child PID, if the operating system created it.
 * @param branch - Existing Host path selection.
 * @returns Sanitized technical log fields; no environment or authenticated URL.
 */
export declare function desktopLaunchIdentity(mainPath: string, hostPath: string, root: string, hostPid: number | undefined, branch: 'runtime' | 'node_modules'): {
    build?: {
        buildId: string;
        sourceRevision: string;
        patchIds: readonly string[];
        rulesRevision: string;
        skillSetSha256: string;
        toolInterfaceVersions: Readonly<Record<string, string>>;
    };
    schemaVersion: number;
    kind: string;
    pid: number;
    hostPid: number | undefined;
    observedAt: string;
    hostBranch: "runtime" | "node_modules";
    mainEntry: {
        path: string;
        bytes: number;
        sha256: string;
        unavailable?: never;
    } | {
        path: string;
        unavailable: string;
        bytes?: never;
        sha256?: never;
    };
    hostEntry: {
        path: string;
        bytes: number;
        sha256: string;
        unavailable?: never;
    } | {
        path: string;
        unavailable: string;
        bytes?: never;
        sha256?: never;
    };
    descriptor: {
        state: string;
        path: string;
        bytes: number;
        sha256: string;
        unavailable?: never;
    } | {
        state: string;
        path: string;
        unavailable: string;
        bytes?: never;
        sha256?: never;
    };
};
//# sourceMappingURL=runtime-identity.d.ts.map