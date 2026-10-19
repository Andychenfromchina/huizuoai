import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { MemberSurfaceProps } from './membership.ts';
/** Brand mark in the existing sidebar seat. @param props - Shell geometry. @returns Outline star. */
export declare function MemberBrandMark({ size }: Pick<PropsRuntime<'sidebar.brand.mark'>, 'size'>): import("react").JSX.Element;
/** Brand copy in the existing sidebar seat. @param props - Localized copy. @returns Brand name. */
export declare function MemberBrandName({ t }: PropsLocale<'membership'>): import("react").JSX.Element;
/** Keep account-scoped form and selection state isolated. @param props - Safe display and view inputs. @returns Main surface. */
export declare function MemberSurface(props: MemberSurfaceProps): import("react").JSX.Element;
//# sourceMappingURL=MemberSurface.d.ts.map