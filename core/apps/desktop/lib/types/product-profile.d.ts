export interface DesktopProductPaths {
    readonly resourcesRoot: string;
    readonly entryRoot: string;
    readonly dshHome: string;
    readonly workspaceRoot: string;
}
/** Called under the existing profile lock before every Host start; never imports user state. */
export declare function prepareDesktopProductProfile(profileDir: string, paths: DesktopProductPaths, localAcceptanceMode?: 'normal' | 'strict-local'): Promise<void>;
//# sourceMappingURL=product-profile.d.ts.map