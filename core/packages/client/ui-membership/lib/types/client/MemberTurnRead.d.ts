/** Known main and directly owned auxiliary requests inside the existing ledger page, without aggregation. */
import type { MemberSurfaceProps } from './membership.ts';
import type { MemberReadView } from './member-reads.ts';
type Props = {
    state: MemberReadView['turn'];
    actions: MemberSurfaceProps['readActions'];
    t: MemberSurfaceProps['t'];
};
/** Every original ledger row remains separately selectable by its real ID. */
export declare function MemberTurnRead({ state, actions, t }: Props): import("react").JSX.Element;
export {};
//# sourceMappingURL=MemberTurnRead.d.ts.map