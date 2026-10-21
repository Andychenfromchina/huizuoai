/**
 * Observe the executed Host entry and selected layer files once after boot.
 * @param entry - Process argv entry selected by the shell.
 * @param layers - Actual ordered bundle/profile/home/overlay paths supplied to the launcher.
 * @param startedAt - Start time retained by this process instance.
 * @returns Post-boot file observations, not an attestation of previously parsed configuration bytes.
 */
export declare function hostRuntimeIdentity(entry: string | undefined, layers: readonly {
    kind: string;
    path: string;
}[], startedAt: string): {
    schemaVersion: number;
    kind: string;
    pid: number;
    parentPid: number;
    configurationBinding: string;
    additionalRuntimeLayers: string;
    startedAt: string;
    observedAt: string;
    entry: {
        path: string;
        bytes: number;
        sha256: string;
        unavailable?: never;
    } | {
        path: string;
        unavailable: string;
        bytes?: never;
        sha256?: never;
    } | {
        unavailable: string;
    };
    layers: ({
        path: string;
        bytes: number;
        sha256: string;
        unavailable?: never;
        kind: string;
        order: number;
    } | {
        path: string;
        unavailable: string;
        bytes?: never;
        sha256?: never;
        kind: string;
        order: number;
    })[];
};
//# sourceMappingURL=runtime-identity.d.ts.map