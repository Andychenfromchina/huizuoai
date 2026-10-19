export type MembershipMessagesInputKind = 'text' | 'vision' | 'file' | 'unknown';
/** Classify the serialized Messages body, after ordinary file/image projections. */
export declare function classifyMessagesInputKind(payload: Readonly<Record<string, unknown>>): MembershipMessagesInputKind;
