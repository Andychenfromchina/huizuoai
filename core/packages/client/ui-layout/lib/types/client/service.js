/** Cross-plugin panel-action face (ctx.layout). */
export class LayoutController {
    panels;
    hasMainPanel;
    panelInfo;
    navigation = new AbortController();
    navigationGuards = new Set();
    /**
     * @param panels - actions of the instance shared with the root entry.
     * @param hasMainPanel - checks the live main-slot registry for a panel id.
     * @param panelInfo - root store's shared central-panel selection source.
     */
    constructor(panels, hasMainPanel, panelInfo) {
        this.panels = panels;
        this.hasMainPanel = hasMainPanel;
        this.panelInfo = panelInfo;
    }
    /** Select a global panel or return to the Conversation. */
    selectPanel(panelId, navigation) {
        if (panelId !== null && !this.hasMainPanel(panelId)) {
            throw new Error(`layout.selectPanel: main panel "${panelId}" is not registered`);
        }
        const accepted = navigation ?? this.beginNavigation();
        if (accepted === null || accepted !== this.navigation.signal || accepted.aborted)
            return false;
        this.navigation.abort();
        this.panels.selectPanel(panelId);
        return true;
    }
    /** @returns the new pending navigation's cancellation signal. */
    beginNavigation() {
        for (const guard of this.navigationGuards)
            if (!guard())
                return null;
        this.navigation.abort();
        this.navigation = new AbortController();
        return this.navigation.signal;
    }
    registerNavigationGuard(guard) {
        this.navigationGuards.add(guard);
        return () => { this.navigationGuards.delete(guard); };
    }
    cancelNavigation() {
        this.navigation.abort();
    }
    /** Invalidate pending navigations when the layout owner is unloaded. */
    dispose() {
        this.navigationGuards.clear();
        this.navigation.abort();
    }
    /** Toggle the sidebar panel (closed ⟷ contract default width). */
    toggleSidebar() {
        this.panels.toggleSidebar();
    }
    /** Report the right panel's track and fullscreen presentation. */
    openRightbar(track, fullscreen) {
        this.panels.openRightbar(track, fullscreen);
    }
    /** Report the right panel as hidden: no track, no handle. */
    closeRightbar() {
        this.panels.closeRightbar();
    }
}
//# sourceMappingURL=service.js.map