import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SidebarSessionViewSnapshot } from '../session-views.ts';
import type { createSidebarRightPanelStore, SidebarRightPanel } from '../panel-store.ts';
import type { SidebarRightPanelHost } from '../service.ts';
import type { SidebarRightPresentation } from './SidebarRight.tsx';
/** Root-only retained Session targets and their committed mount lifetimes. */
export interface RightbarRootInjected {
    readonly hooks: {
        readonly views: HostObservable<readonly SidebarSessionViewSnapshot[]>;
    };
    readonly mountView: (reference: SessionReference) => () => void;
    readonly bindPanelHost: (host: SidebarRightPanelHost) => () => void;
    readonly closePanel: (key?: string) => boolean;
    readonly togglePanelFullscreen: (panel: SidebarRightPanel) => void;
    readonly syncPresentation: (presentation: SidebarRightPresentation) => void;
}
type RootProps = PropsRuntime<'rightbar'> & PropsRenderSlots<'rightbar.session' | 'rightbar.panel'> & InjectFace<RightbarRootInjected> & PropsStore<ReturnType<typeof createSidebarRightPanelStore>> & PropsLocale<'sidebarRight'>;
/**
 * Keep independent Session subtrees and hide those outside the selected Conversation.
 * @param props - frame geometry, view targets and the authorized Session renderer.
 * @returns the foreground and retained background Sidebars.
 */
export declare function RightbarRoot({ usePanelInfo, useViews, useStore, bindPanelHost, ...props }: RootProps): import("react").JSX.Element;
export {};
//# sourceMappingURL=RightbarRoot.d.ts.map