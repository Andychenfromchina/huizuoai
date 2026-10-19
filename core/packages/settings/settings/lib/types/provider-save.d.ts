import type { Context } from '@deepseek-ai/cordis';
import type { SettingsForms, SettingsPathOp } from './index.ts';
import type { ProviderSaveRequest, ProviderSaveView } from './types.ts';
/** Trusted in-process authority, never accepted from the renderer. */
export interface ProviderAccess {
    accountOwner: {
        platformOrigin: string;
        memberId: string;
    };
    assertCurrent(): void;
}
/** Owns only non-secret pending/history metadata; active values remain in the existing profile. */
export declare class ProviderSaves {
    private readonly ctx;
    private readonly settings;
    private readonly validateMutation;
    private closed;
    constructor(ctx: Context, settings: SettingsForms, validateMutation: (ns: string, ops: SettingsPathOp[], revision: number, guard: () => void) => Promise<void>);
    private capture;
    private load;
    private save;
    private find;
    private snapshot;
    /** Prepare is idempotent by owner/op/digest; it does not touch credentials or active profile values. */
    prepare(value: ProviderSaveRequest): Promise<ProviderSaveView>;
    /** Read-only recovery of the exact original operation, including uncertain activation. */
    read(operationId: string): Promise<ProviderSaveView>;
    /** Confirm the original native write, fence the original revision, then edit through the existing profile transaction. */
    activate(operationId: string): Promise<ProviderSaveView>;
    /** Authorize immutable pending writes and confirmed historical reads for the original member/ref. */
    authorize(ref: string, mode: string, supplied: ProviderAccess, operationId?: string): Promise<void>;
}
//# sourceMappingURL=provider-save.d.ts.map