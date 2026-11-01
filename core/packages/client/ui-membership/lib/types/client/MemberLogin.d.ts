import type { ReactNode } from 'react';
import type { MemberSurfaceProps } from './membership.ts';
type LoginProps = Pick<MemberSurfaceProps, 'useMembership' | 'memberActions' | 't'>;
/** Keep same-owner drafts mounted; switch only after the shared mirror completed workspace rebinding. */
export declare function MemberAccess(props: LoginProps & {
    children: ReactNode;
}): import("react").JSX.Element;
/** A guest workspace contains no business controls or prior account content. */
export declare function MemberLoginWorkspace(props: LoginProps): import("react").JSX.Element;
/** Keep a manual draft through validation; discard it on close, cancellation or successful authentication. */
export declare function MemberLoginDialog({ useMembership, memberActions, t, onClose }: LoginProps & {
    onClose: () => void;
}): import("react").JSX.Element;
export {};
//# sourceMappingURL=MemberLogin.d.ts.map