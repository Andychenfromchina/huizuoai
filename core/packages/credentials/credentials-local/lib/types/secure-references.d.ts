/**
 * Reference half of the existing provider: Host member capture + trusted OS adapter.
 * Never reads environment values or writes a plaintext secret. Adapter absence rejects.
 */
import type { CredentialAccess, CredentialInfo, CredentialWriteStatus, ResolvedCredential } from '@deepseek-ai/dsh-credentials';
interface Owner {
    platformOrigin: string;
    memberId: string;
}
interface NativeRequest {
    accountOwner: Owner;
    ref: string;
    operationId?: string;
    assertCurrent(): void;
}
/** Native owner must journal original operations and atomically put an immutable owner/ref. */
export interface CredentialSecureStorage {
    storageKind: 'os-secure';
    read(input: NativeRequest): Promise<{
        status: 'missing' | 'legacy-unowned';
    } | {
        status: 'found';
        accountOwner: Owner;
        ref: string;
        value: string;
    }>;
    writeOnce(input: NativeRequest & {
        operationId: string;
        value: string;
    }): Promise<CredentialWriteStatus>;
    queryWrite(input: NativeRequest & {
        operationId: string;
    }): Promise<CredentialWriteStatus>;
}
interface HostServices {
    get(name: string): unknown;
    reflect?: {
        _getImpl(name: string): unknown;
    };
}
/** Uses current Host authority even when a trusted in-process consumer supplies its original capture. */
export declare function createSecureReferenceAccess(ctx: HostServices, legacyPresent: (ref: string) => boolean, closed: () => boolean): {
    capture: (supplied?: CredentialAccess) => {
        accountOwner: Readonly<{
            platformOrigin: string;
            memberId: string;
        }>;
        assertCurrent: () => void;
    };
    resolve(ref: string, supplied?: CredentialAccess): Promise<ResolvedCredential | undefined>;
    describe(ref: string, supplied?: CredentialAccess): Promise<CredentialInfo>;
    set(ref: string, value: string, supplied?: CredentialAccess, operationId?: string): Promise<void>;
    queryWrite(ref: string, operationId: string, supplied?: CredentialAccess): Promise<CredentialWriteStatus>;
    unset(ref: string, supplied?: CredentialAccess): Promise<void>;
};
export {};
//# sourceMappingURL=secure-references.d.ts.map