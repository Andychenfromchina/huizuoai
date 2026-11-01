import type { MemberSurfaceProps } from './membership.ts';
/** Only the Host authenticates and validates account-state. */
export declare function MemberSessionPanel({ useMembership, memberActions, t }: Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>): import("react").JSX.Element;
/** Show only Host-confirmed reasons; general failures do not diagnose a remote network or service. */
export declare function MemberSessionStatus({ useMembership, memberActions, t, loginFailed }: Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'> & {
    loginFailed?: boolean;
}): import("react").JSX.Element | null;
/** Only opaque account references and masked metadata enter the shared account chooser. */
export declare function RememberedMemberAccounts({ useMembership, memberActions, t, loginDisabled, acknowledgedLogoutScope, onSelect }: Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'> & {
    loginDisabled?: boolean;
    acknowledgedLogoutScope?: string;
    onSelect?: () => void;
}): import("react").JSX.Element | null;
/** All login surfaces consume the same cancellation presentation; no ref enters React. */
export declare function MemberLoginCancellation({ useMembership, memberActions, t }: Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>): import("react").JSX.Element | null;
//# sourceMappingURL=MemberSessionPanel.d.ts.map