/** Type-only boundary for the shipped, dynamically loaded membership startup module. */
import type { PrepareHost } from '@deepseek-ai/dsh/profile-boot';
export interface RootAcceptanceIntent {
    readonly controlId: string;
    readonly platformOrigin: string;
    readonly route: 'direct_key:messages';
    readonly memberId: string;
    readonly sessionId: string;
    readonly releaseRef: {
        readonly path: string;
        readonly bytes: number;
        readonly sha256: string;
    };
}
export type RootAcceptanceReceipt = Omit<RootAcceptanceIntent, 'route'> & {
    readonly state: 'armed';
};
export type RootAcceptanceActivator = (intent: RootAcceptanceIntent) => Promise<RootAcceptanceReceipt>;
export interface MembershipStartupModule {
    createElectronMembershipStartup(resourcesRoot: string, dshHome: string, workspaceRoot: string, options: {
        localAcceptanceMode?: 'strict-local';
    }): PrepareHost & {
        activateRootAcceptanceOnce: RootAcceptanceActivator;
    };
}
//# sourceMappingURL=startup-contract.d.ts.map