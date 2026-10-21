import type { RootAcceptanceActivator, RootAcceptanceReceipt } from './startup-contract.ts';
/** One channel for this Host lifetime. Its trigger contains correlation metadata only. */
export declare function createRootAcceptanceControl(activate: RootAcceptanceActivator, available: () => boolean): (message: unknown) => Promise<{
    readonly state: 'bound';
} | RootAcceptanceReceipt>;
//# sourceMappingURL=root-acceptance.d.ts.map