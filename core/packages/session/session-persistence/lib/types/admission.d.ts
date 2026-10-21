/** Transient Host admission for persistence reads; stored ownership remains on SessionHeader. */
import type { AccountOwner } from '@deepseek-ai/dsh-session';
declare const sessionAdmissionBrand: unique symbol;
/** In-memory capability issued only by its owning persistence service; never serialized. */
export interface SessionAdmission {
    readonly [sessionAdmissionBrand]: true;
    /** Frozen verified owner for new-session metadata; access still requires assertAdmission(). */
    readonly accountOwner: AccountOwner;
}
/** Verified Host identity captured before a storage operation begins. */
export interface SessionAdmissionCapture {
    readonly accountOwner: AccountOwner;
    /** Reject after identity or the original Host registration changes. */
    assertCurrent(): void;
}
export {};
//# sourceMappingURL=admission.d.ts.map