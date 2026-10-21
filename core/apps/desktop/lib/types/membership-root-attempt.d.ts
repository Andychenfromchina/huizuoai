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
export declare function trustedPath(value: unknown): value is string;
/** Copy the trusted six fields before any await; callers cannot mutate the fixed dispatch. */
export declare function fixedRootAcceptanceIntent(value: unknown): RootAcceptanceIntent;
/** The unexported identity cannot be recovered from JSON or from the diagnostic reader. */
declare const permitType: unique symbol;
export interface RootDispatchPermit {
    readonly [permitType]: true;
}
/** Only an already-authorized parent composition supplies this path. Configuration performs no I/O. */
export declare function createRootDispatchAttempt(path: string, value: RootAcceptanceIntent): () => Promise<RootDispatchPermit>;
/** Consume synchronously immediately before the original child.send control path. */
export declare function consumeRootDispatchPermit(permit: RootDispatchPermit): void;
/** Diagnostic only. MISSING/UNKNOWN never authorizes a new dispatch or creates a permit. */
export declare function readRootDispatchAttempt(path: string, value: RootAcceptanceIntent): Promise<'MISSING' | 'ATTEMPTED' | 'UNKNOWN'>;
export {};
//# sourceMappingURL=membership-root-attempt.d.ts.map