import type { ModelsOperations } from './operations.ts';
import type { ProviderSave, SaveRecord, SaveRequest } from './provider-save.ts';
import type { en } from './locales.ts';
type Namespace = Awaited<ReturnType<ProviderSave['refresh']>>['namespace'];
interface SaveLifecycle {
    namespace: string;
    onFresh: (namespace: Namespace) => void;
    onOwnerChanged: () => void;
}
export declare function useProviderSave(operations: ModelsOperations, editor: string, t: (key: keyof typeof en) => string, onRecovered?: (namespace: Namespace, row: SaveRecord) => void, lifecycle?: SaveLifecycle): {
    record: SaveRecord | null;
    error: string | undefined;
    busy: boolean;
    accessReady: boolean;
    ownerGeneration: string | undefined;
    disabled: boolean;
    restoredDraft: Record<string, unknown> | undefined;
    cancel: () => void;
    start: (request: Omit<SaveRequest, "operationId">, draft: Record<string, unknown>, key: string, onConfirmed?: () => void) => Promise<SaveRecord | undefined>;
    controls: import("react").JSX.Element;
};
export {};
//# sourceMappingURL=useProviderSave.d.ts.map