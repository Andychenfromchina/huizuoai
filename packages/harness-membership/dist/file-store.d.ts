import { type RequestStateStore, type UsageEventPayload, type UsageOutbox, type UsageReceiptStore, type UsageSettlementFailure } from './index.js';
export type OneQuestionBinding = Readonly<{
    controlId: string;
    ownerId: string;
    platformOrigin: string;
    route: 'direct_key:messages' | 'platform_proxy:messages';
    memberId: string;
    sessionId: string;
    generation: number;
}>;
export type OneQuestionAdmission = Readonly<{
    messageId: string;
    rpcId: string;
}>;
export type OneQuestionTurn = Readonly<{
    sessionId: string;
    turn: number;
    turnStartSeq: number;
}>;
export type OneQuestionSlot = Readonly<{
    version: 1;
    binding: OneQuestionBinding;
    admission?: OneQuestionAdmission;
    consumption?: OneQuestionTurn;
}>;
export type OneQuestionAllowance = Readonly<{
    arm(binding: OneQuestionBinding): Promise<void>;
    admit(binding: OneQuestionBinding, admission: OneQuestionAdmission): Promise<void>;
    consume(binding: OneQuestionBinding, admission: OneQuestionAdmission, turn: OneQuestionTurn): Promise<void>;
    read(): Promise<OneQuestionSlot | null>;
}>;
/** Read-only admission proof; only this module's FileMembershipStore can register. */
export declare function isFileMembershipBinding(requestStore: RequestStateStore, usageOutbox: UsageOutbox, receipts: UsageReceiptStore): boolean;
/**
 * Node/Host-only adapter. Create one owner per protected directory, not in the
 * renderer or multiple Host processes. Tokens and provider keys are not stored.
 * Every mutation is fsynced to a mode-0600 file and atomically renamed; parse or
 * I/O failures propagate, never reset the only accounting evidence to empty.
 */
export declare class FileMembershipStore {
    private readonly directory;
    private tail;
    private readonly file;
    private readonly receiptCapability;
    private directoriesSynced;
    private oneQuestionArmAttempted;
    private oneQuestionAdmitAttempted;
    private oneQuestionConsumeAttempted;
    private oneQuestionArmed;
    private oneQuestionAdmitted;
    constructor(directory: string);
    readonly oneQuestionAllowance: OneQuestionAllowance;
    readonly requestStore: RequestStateStore;
    readonly usageOutbox: UsageOutbox;
    listDeadLetters(): Promise<{
        event: UsageEventPayload;
        failure: UsageSettlementFailure;
    }[]>;
    private load;
    private read;
    private change;
}
