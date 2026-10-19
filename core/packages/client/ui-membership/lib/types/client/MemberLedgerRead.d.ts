import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { MemberReadView } from './member-reads.ts';
import type { MemberSurfaceProps } from './membership.ts';
type T = PropsLocale<'membership'>['t'];
type Actions = MemberSurfaceProps['readActions'];
/** Money movement and usage charge are deliberately separate columns. */
export declare function LedgerRows({ state, onSelect, t }: {
    state: MemberReadView['ledger'];
    onSelect: (id: string) => void;
    t: T;
}): import("react").JSX.Element;
/** Apply filters as one query; subsequent pages use the server's normalized filters. */
export declare function MemberLedgerRead({ state, actions, t }: {
    state: MemberReadView['ledger'];
    actions: Actions;
    t: T;
}): import("react").JSX.Element;
/** Render original evidence fields without calculating a fee or replacing provenance. */
export declare function MemberLedgerDetailRead({ state, actions, t }: {
    state: MemberReadView['detail'];
    actions: Actions;
    t: T;
}): import("react").JSX.Element | null;
/** Current server notifications only, without history/ack or fabricated ledger navigation. */
export declare function MemberNotifications({ state, actions, t }: {
    state: MemberReadView['notifications'];
    actions: Actions;
    t: T;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=MemberLedgerRead.d.ts.map