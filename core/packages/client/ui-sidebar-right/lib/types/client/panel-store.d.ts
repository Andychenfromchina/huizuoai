/** Identity and localized title of the one displayed business panel. */
export interface SidebarRightPanel {
    readonly key: string;
    readonly title: string;
}
/** Ephemeral view state; business drafts remain with their owning plugin. */
export interface SidebarRightPanelState {
    panel: SidebarRightPanel | null;
    fullscreen: boolean;
}
/** Create the root registration's panel store; no Session or persistence is involved. */
export declare function createSidebarRightPanelStore(): import("@deepseek-ai/dsh-client-store").EngineStoreHandle<SidebarRightPanelState, {
    open: (draft: SidebarRightPanelState, key: string, title: string) => void;
    close: (draft: SidebarRightPanelState) => void;
    toggleFullscreen: (draft: SidebarRightPanelState) => void;
}>;
//# sourceMappingURL=panel-store.d.ts.map