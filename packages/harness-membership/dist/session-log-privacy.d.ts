/** Explicit-consent validation for optional Session-log fields on member requests. */
export interface SessionLogAccountOwner {
    readonly platformOrigin: string;
    readonly memberId: string;
}
export interface SessionLogConsent {
    readonly at: number;
    readonly receiver: 'deepseek-official';
    readonly accountOwner: SessionLogAccountOwner;
}
/** Accept only a complete, current-account, time-bounded consent record. */
export declare function validSessionLogConsent(value: unknown): value is SessionLogConsent;
/** Check the consent envelope, its Session owner and every included event timestamp. */
export declare function hasVerifiedSessionLogConsent(value: unknown): boolean;
/** Retain a direct log only when its consent also matches the captured login. */
export declare function normalizeDirectSessionLogBody<T extends Record<string, unknown>>(body: T, accountOwner: SessionLogAccountOwner): T;
/** Remove the optional log extension whenever its consent cannot be verified. */
export declare function normalizeSessionLogBody<T extends Record<string, unknown>>(body: T): T;
/** Proxy servers cannot independently verify client consent, so they never receive this optional field. */
export declare function omitProxySessionLogBody<T extends Record<string, unknown>>(body: T): T;
