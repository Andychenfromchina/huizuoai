import type { Dialog } from 'electron';
import type { DesktopHostProcess } from './host-process.ts';
import { type RootAcceptanceIntent, type RootAcceptanceReceipt } from './membership-root-attempt.ts';
interface BoundIntent {
    readonly state: 'bound';
    readonly bodySha256: string;
    readonly bodyBytes: number;
    readonly intent: RootAcceptanceIntent;
}
/** One closure per main lifetime; menu refresh/backend recreation must retain it. */
export declare function createRootAcceptanceNativeActions(dialog: Pick<Dialog, 'showOpenDialog' | 'showMessageBox'>, currentHost: () => DesktopHostProcess | undefined, attemptPath: string | undefined, enabled: () => boolean): {
    loadIntent(): Promise<BoundIntent | null>;
    execute(): Promise<RootAcceptanceReceipt | null>;
};
export {};
//# sourceMappingURL=membership-root-native.d.ts.map