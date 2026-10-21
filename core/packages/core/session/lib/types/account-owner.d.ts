import type { AccountOwner } from './types.ts';
/**
 * Snapshot a persisted owner without assigning an owner to historical records.
 * @param value - an optional owner from trusted creation metadata or stored JSON.
 * @returns a detached frozen owner, or undefined only for an absent owner.
 * @throws if a present owner is not exactly a canonical platform origin and member id.
 */
export declare function snapshotAccountOwner(value: unknown): AccountOwner | undefined;
//# sourceMappingURL=account-owner.d.ts.map