/** Check the normal-build log, every TypeScript input, and exact dist files for both membership workspaces. */
export declare function verifyHuizuoBuildArtifacts(manifestPath: string, sourceRoot: string): {
    readonly path: string;
    readonly sha256: string;
    readonly fileSet: ReadonlySet<string>;
};
//# sourceMappingURL=huizuo-build-artifacts.d.ts.map