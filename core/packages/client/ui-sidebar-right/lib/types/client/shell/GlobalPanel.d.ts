import type { RefObject } from 'react';
import type { PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots';
import type { SidebarRightPanel } from '../panel-store.ts';
import type { SidebarRightPresentation } from './SidebarRight.tsx';
type GlobalPanelProps = PropsLocale<'sidebarRight'> & PropsRenderSlots<'rightbar.panel'> & {
    readonly panel: SidebarRightPanel;
    readonly fullscreen: boolean;
    readonly width: number;
    readonly viewportWidth: number;
    readonly canShow: boolean;
    readonly panelRef: RefObject<HTMLElement>;
    readonly closePanel: (key?: string) => boolean;
    readonly togglePanelFullscreen: (panel: SidebarRightPanel) => void;
    readonly syncPresentation: (presentation: SidebarRightPresentation) => void;
};
/** Render native geometry without adopting, creating or selecting a Session. */
export declare function GlobalPanel({ panel, fullscreen: manualFullscreen, width, viewportWidth, canShow, panelRef, closePanel, togglePanelFullscreen, syncPresentation, renderSlot, t }: GlobalPanelProps): import("react").JSX.Element;
export {};
//# sourceMappingURL=GlobalPanel.d.ts.map