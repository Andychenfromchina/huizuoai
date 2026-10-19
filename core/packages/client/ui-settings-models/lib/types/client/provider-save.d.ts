/** Non-secret original-operation journal. Host alone allocates refs and authorizes saves. */
import type { Context } from '@deepseek-ai/cordis';
type Settings = Context['remote']['settings'];
export type SaveRequest = Parameters<Settings['prepareProviderSave']>[0];
type Reply = Awaited<ReturnType<Settings['readProviderSave']>>;
export type SaveView = Extract<Reply, {
    ok: true;
}>['value'];
export interface SaveOwner {
    ownerKey: string;
    generation: string;
}
/** Current directory authorization, including an unverified null owner. */
export interface SaveAccess {
    allowed: boolean;
    ownerKey: string | null;
    generation: string;
}
type Confirmed = (row: SaveRecord) => void;
export interface SaveRecord {
    version: 1;
    editor: string;
    request: SaveRequest;
    draft: Record<string, unknown>;
    phase: 'prepareRejected' | 'rejectedClosed' | 'prepareUnknown' | 'prepared' | 'writeUnknown' | 'credentialSaved' | 'activateUnknown' | 'complete';
    pending: SaveView | null;
}
export type SaveFailure = 'saveUnavailable' | 'saveConflict' | 'saveUnknown' | 'saveSecureUnavailable' | 'saveMemberChanged';
export declare function createProviderSave(ctx: Context): {
    capture: () => SaveOwner;
    check: (who: SaveOwner) => void;
    read: (who: SaveOwner) => SaveRecord | null;
    access: () => SaveAccess | undefined;
    subscribe: (listener: () => void) => () => void;
    refresh: (who: SaveOwner, ns: string) => Promise<{
        namespace: import("@deepseek-ai/dsh-settings/types").SettingsNamespaceView;
        record: SaveRecord | null;
    }>;
    start: (who: SaveOwner, editor: string, request: Omit<SaveRequest, "operationId">, draft: Record<string, unknown>, key: string, onOperation: (row: SaveRecord) => void, onConfirmed?: Confirmed) => Promise<SaveRecord>;
    recoverRejected: (who: SaveOwner, expected: SaveRecord) => Promise<{
        record: SaveRecord;
        namespace: import("@deepseek-ai/dsh-settings/types").SettingsNamespaceView;
    }>;
    query: (who: SaveOwner, expected: SaveRecord, onConfirmed?: Confirmed) => Promise<SaveRecord>;
    activate: (who: SaveOwner, expected: SaveRecord) => Promise<SaveRecord>;
};
export type ProviderSave = ReturnType<typeof createProviderSave>;
export {};
//# sourceMappingURL=provider-save.d.ts.map