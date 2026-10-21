/**
 * `ctx.sidebarRight`: what other plugins may ask of this column.
 *
 * Session tab surfaces are per session and their state lives in that session's store
 * instance, which the slot runtime mints per session and a root service cannot
 * reach on its own. Two paths lead in. The mounted seat publishes its binding —
 * session id, bound actions, its surface — for exactly as long as it is mounted,
 * and every Session tab command goes through that binding; a command
 * arriving with no seat mounted has no session to act on and fails loudly rather
 * than writing into a surface nobody is drawing. `mounted` publishes that
 * binding's session as an observable, so a consumer that wants to open content
 * as soon as a seat is on screen subscribes to it instead of assuming one is
 * bound when its own effect runs. And the plugin adopts each
 * session's store instance as the runtime mints it, so the controller reaches
 * any session's store by id and syncs the Tab domain from that store's commits.
 *
 * A tab's own actions (`tabActions`) aim at the session the tab is in, not at
 * the mounted one: they run through that session's adopted store, so a callback
 * fired after the user switched sessions still lands where its tab is, and they
 * do nothing for a session whose store was never minted.
 *
 * `openResource` and `openTab` navigate Session tab surfaces: the conversation's file links, a
 * tool row's line reference, the strip's add control, a guide entry box, a file
 * tree's rows. A resource is claimed through the registry by address; a page is
 * named by kind and recorded at the address this package composes for it. Both
 * hand the store one settled intent and record the navigation in the Tab
 * domain. Placement is the caller's option, never a type's property.
 *
 * The registration adopts Session stores and injects the mounted seat binding;
 * callers use the service's navigation methods. Independent business panels
 * use a root store and `rightbar.panel`; they do not acquire Session identity.
 */
import { sidebarTargetFromElement } from "./focus.js";
import { randomUUID } from '@deepseek-ai/dsh-util-crypto';
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { activeDockPaneId, canSplit, findContentTab, dockPaneIds, findTabPane, getPane } from '@deepseek-ai/dsh-client-ui-dockkit';
import { pageAddress } from "./contract/seed.js";
import { canCloseTab } from "./stores.js";
import { TabDomain } from "./tab-domain.js";
import { SidebarTabInventory } from "./tab-inventory.js";
/**
 * Create the public controller and the plugin-private store adoption callback.
 * Adoption reconciles restored records before any seat renders, then follows commits.
 * @param tabs - registered tab types.
 * @param pin - resource retention for an occurrence's lifetime.
 * @returns the controller and plugin-owned adoption and scope-removal callbacks.
 */
export function createSidebarRightController(tabs, pin) {
    const adopted = new Map();
    const inventory = new SidebarTabInventory();
    const controller = new SidebarRightController(tabs, pin, adopted, inventory.source);
    return {
        controller,
        forget: (sessionId) => { inventory.remove(sessionId); },
        adopt(sessionId, store) {
            adopted.get(sessionId)?.unsubscribe();
            const sync = () => {
                const surface = store.getSnapshot().bySession[sessionId];
                inventory.update(sessionId, Object.values(surface?.layout.tabs ?? {}));
                if (surface !== undefined)
                    controller.tabDomain.sync(sessionId, surface.layout);
            };
            const adoption = { store, unsubscribe: store.subscribe(sync) };
            adopted.set(sessionId, adoption);
            sync();
            return () => {
                adoption.unsubscribe();
                if (adopted.get(sessionId) === adoption)
                    adopted.delete(sessionId);
            };
        },
    };
}
/** The scheme every resource address carries; anything else is not a resource this face opens. */
const RESOURCE_SCHEME = 'dsh-resource://';
/** Cross-plugin right-Sidebar face (ctx.sidebarRight). */
export class SidebarRightController {
    tabs;
    adopted;
    /** Open tab metadata across saved and adopted Sessions, independent of visible seats. */
    openTabs;
    mountedSession = createSnapshotStore(undefined);
    /** The mounted seat's session; see {@link ISidebarRight.mounted}. */
    mounted = this.mountedSession;
    binding;
    closeHandlers = new Map();
    panelStore;
    panelHost;
    panelExists = () => false;
    panelGuards = new Map();
    /** Bind root registration state and live slot lookup for this plugin lifetime. */
    adoptPanelStore(store, hasPanel) {
        this.panelStore = store;
        this.panelExists = hasPanel;
        return () => {
            if (this.panelStore !== store)
                return;
            this.panelStore = undefined;
            this.panelGuards.clear();
        };
    }
    /** Bind focus operations only while the independent root seat is mounted. */
    bindPanelHost(host) {
        this.panelHost = host;
        return () => { if (this.panelHost === host)
            this.panelHost = undefined; };
    }
    openPanel(key, options) {
        if (!this.panelExists(key))
            throw new Error(`sidebarRight.openPanel: panel "${key}" is not registered`);
        const store = this.requirePanelStore();
        const host = this.requirePanelHost();
        const current = store.getSnapshot().panel;
        if (current?.key !== key && !this.acceptPanelLeave(current?.key))
            return false;
        host.commit(() => { store.actions.open(key, options.title); }, true);
        return true;
    }
    closePanel(key) {
        const store = this.panelStore;
        const current = store?.getSnapshot().panel;
        if (!store || !current || (key !== undefined && current.key !== key))
            return false;
        const host = this.requirePanelHost();
        if (!this.acceptPanelLeave(current.key))
            return false;
        host.commit(() => { store.actions.close(); }, false);
        return true;
    }
    activePanel() { return this.panelStore?.getSnapshot().panel?.key ?? null; }
    registerPanelGuard(key, guard) {
        const guards = this.panelGuards.get(key) ?? new Set();
        this.panelGuards.set(key, guards);
        guards.add(guard);
        return () => {
            guards.delete(guard);
            if (guards.size === 0 && this.panelGuards.get(key) === guards)
                this.panelGuards.delete(key);
        };
    }
    /** Native commands capture the actual root panel, never a background Session tab. */
    panelTarget(element) {
        const panel = this.panelStore?.getSnapshot().panel;
        return panel && element?.closest('[data-sidebar-right-global-panel]')?.dataset.sidebarRightGlobalPanel === panel.key
            ? panel : undefined;
    }
    /** A close/reopen creates a new target; same-key focus keeps it current. */
    isPanelTargetCurrent(target) { return this.panelStore?.getSnapshot().panel === target; }
    /** Toggle presentation of a captured root panel without changing its body. */
    togglePanelFullscreen(target) {
        if (this.isPanelTargetCurrent(target) && !this.requirePanelHost().automaticFullscreen())
            this.requirePanelStore().actions.toggleFullscreen();
    }
    /** Removed registrations cannot retain an empty body or an obsolete leave check. */
    retainPanels(keys) {
        for (const key of this.panelGuards.keys())
            if (!keys.has(key))
                this.panelGuards.delete(key);
        const key = this.activePanel();
        if (key !== null && !keys.has(key))
            this.panelStore?.actions.close();
    }
    /** Existing Conversation opens replace a business pane only after its guard accepts. */
    revealSession() {
        if (this.activePanel() === null)
            return true;
        if (!this.requirePanelHost().sessionAvailable())
            throw new Error('sidebarRight: no session surface is mounted');
        return this.closePanel();
    }
    acceptPanelLeave(key) {
        if (key !== undefined)
            for (const guard of this.panelGuards.get(key) ?? [])
                if (!guard())
                    return false;
        return true;
    }
    requirePanelStore() {
        if (!this.panelStore)
            throw new Error('sidebarRight: no root panel store is mounted');
        return this.panelStore;
    }
    requirePanelHost() {
        if (!this.panelHost)
            throw new Error('sidebarRight: no root panel host is mounted');
        return this.panelHost;
    }
    /**
     * Register resource cleanup before explicit removal. Failure preserves the tab.
     * @param kind - tab kind owned by the registering plugin.
     * @param handler - saves any background cleanup before returning and allowing removal.
     * @returns an effect-scoped unregister callback.
     */
    registerCloseHandler(kind, handler) {
        if (this.closeHandlers.has(kind))
            throw new Error(`sidebarRight: close handler already registered for ${kind}`);
        this.closeHandlers.set(kind, handler);
        return () => { if (this.closeHandlers.get(kind) === handler)
            this.closeHandlers.delete(kind); };
    }
    /**
     * The Tab domain this controller navigates into; synced from each adopted
     * store's commits, read by the seat for each body's owner share.
     */
    tabDomain;
    /**
     * @param tabs - the tab-type registry consulted to claim an address.
     * @param pin - `ctx.resources.pin`, which the Tab domain holds addresses with.
     * @param adopted - plugin-owned session stores used by occurrence actions.
     * @param openTabs - plugin-owned metadata source across saved and adopted layouts.
     */
    constructor(tabs, pin, adopted = new Map(), openTabs = new SidebarTabInventory().source) {
        this.tabs = tabs;
        this.adopted = adopted;
        this.openTabs = openTabs;
        this.tabDomain = new TabDomain(this, pin);
    }
    /**
     * Read the committed tabs of a Session so providers can restore their content.
     * @param sessionId - Session whose layout has been adopted.
     * @returns its open records, or an empty list before adoption.
     */
    tabsIn(sessionId) {
        return Object.values(this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]?.layout.tabs ?? {});
    }
    /**
     * Adopt the mounted seat's binding, replacing any previous one.
     *
     * Called from the seat while it is mounted, and released when it leaves.
     * @param binding - the mounted seat's session, actions, and the store's surfaces.
     * @returns a release callback that clears exactly this binding.
     */
    bind(binding) {
        this.binding = binding;
        this.publishMounted();
        return () => {
            // A newer seat may already have taken over; only the binding that is
            // still ours may be cleared.
            if (this.binding !== binding)
                return;
            this.binding = undefined;
            this.publishMounted();
        };
    }
    /** Publish the mounted session only when it changes; a republished binding for the same session is silent. */
    publishMounted() {
        const next = this.binding?.sessionId;
        if (this.mountedSession.getSnapshot() !== next)
            this.mountedSession.set(next);
    }
    /**
     * Open a resource: claim it, place it, reveal the column, record the navigation.
     * @param address - a `dsh-resource://<type>/…` address.
     * @param options - placement, the opening type, and navigation parameters.
     */
    openResource(address, options = {}) {
        if (!this.revealSession())
            return;
        const { sessionId, actions } = this.require();
        this.placeResource(sessionId, actions, address, options);
    }
    /**
     * Open a page type by kind at the address this package records pages under.
     * @param kind - the page type's kind.
     * @param options - placement and that kind's navigation parameters.
     */
    openTab(kind, options = {}) {
        if (!this.revealSession())
            return;
        const { sessionId, actions } = this.require();
        this.placeTab(sessionId, actions, kind, options);
    }
    /**
     * Open a resource in one session, for a tab's own action; nothing happens
     * for a session whose store was never adopted or whose adoption was released.
     * Not part of `ISidebarRight`: the Tab domain's path.
     * @param sessionId - the session the acting tab is in.
     * @param address - a `dsh-resource://<type>/…` address.
     * @param options - placement, the opening type, and navigation parameters.
     */
    openResourceIn(sessionId, address, options = {}) {
        const actions = this.actionsFor(sessionId);
        if (actions !== undefined)
            this.placeResource(sessionId, actions, address, options);
    }
    /**
     * Open a page type in one session, for a tab's own action; nothing happens
     * for a session whose store was never adopted or whose adoption was released.
     * Not part of `ISidebarRight`: the Tab domain's path.
     * @param sessionId - the session the acting tab is in.
     * @param kind - the page type's kind.
     * @param options - placement and that kind's navigation parameters.
     */
    openTabIn(sessionId, kind, options = {}) {
        const actions = this.actionsFor(sessionId);
        if (actions !== undefined)
            this.placeTab(sessionId, actions, kind, options);
    }
    /**
     * Close a tab of one session, preserving the sole docked guide; nothing happens
     * for a session whose store was never adopted or whose adoption was released.
     * Not part of `ISidebarRight`: the Tab domain's path.
     * @param sessionId - the session the tab is in.
     * @param tabId - the tab to close.
     */
    closeIn(sessionId, tabId) {
        const actions = this.actionsFor(sessionId);
        const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId];
        if (actions === undefined || surface === undefined)
            return;
        const tab = surface.layout.tabs[tabId];
        if (tab === undefined || !canCloseTab(surface, tabId))
            return;
        this.removeAfterCleanup(sessionId, tab, () => { actions.closeTab(sessionId, tabId); });
    }
    removeAfterCleanup(sessionId, tab, commit) {
        this.closeHandlers.get(tab.kind)?.(sessionId, tab);
        commit();
    }
    /** Claim a resource and place it in one session; an address outside the scheme or one no type claims throws. */
    placeResource(sessionId, actions, address, options) {
        if (!address.startsWith(RESOURCE_SCHEME)) {
            throw new Error(`sidebarRight: no registered tab type claims "${address}"`);
        }
        this.place(sessionId, actions, this.tabs.claim(address, options.kind), address, options, options.params);
    }
    /** Place a page type in one session at the address pages are recorded under; an unregistered kind throws. */
    placeTab(sessionId, actions, kind, options) {
        const definition = this.tabs.get(kind);
        if (definition === undefined)
            throw new Error(`sidebarRight: no tab type is registered as "${kind}"`);
        const address = definition.multiple === true ? `${pageAddress(kind)}/${randomUUID()}` : pageAddress(kind);
        this.place(sessionId, actions, { kind, contentId: address, title: definition.title(address) }, address, options, options.params);
    }
    /** The steps both opens share: one store intent, and the navigation record for the tab it settles on. */
    place(sessionId, actions, claim, address, placement, params) {
        const surface = this.adopted.get(sessionId)?.store.getSnapshot().bySession[sessionId]
            ?? (this.binding?.sessionId === sessionId ? this.binding.surfaces[sessionId] : undefined);
        const targetPane = surface === undefined ? undefined : placement.paneId ?? activeDockPaneId(surface.layout);
        const target = targetPane === undefined ? undefined : surface?.layout.nodes[targetPane];
        const preferNewPane = placement.preferNewPane === true
            && placement.replaceTab === undefined
            && surface !== undefined
            && target?.kind === 'pane'
            && target.host === 'dock'
            && target.tabs.length > 0
            && canSplit(surface.layout)
            && dockPaneIds(surface.layout).length < 2
            && this.binding?.sessionId === sessionId
            && this.binding.canSplitPane(target.id);
        const commit = () => {
            actions.openContent(sessionId, {
                kind: claim.kind,
                contentId: claim.contentId,
                title: claim.title,
                ...placement.paneId === undefined ? {} : { paneId: placement.paneId },
                ...preferNewPane ? { preferNewPane: true } : {},
                ...placement.replaceTab === undefined ? {} : { replaceTab: placement.replaceTab },
                ...placement.revealIfOpened === undefined ? {} : { revealIfOpened: placement.revealIfOpened },
            }, (tabId) => { this.tabDomain.navigate(sessionId, tabId, { address, params }); });
        };
        const layout = surface?.layout;
        const replaced = placement.replaceTab === undefined ? undefined : layout?.tabs[placement.replaceTab];
        const revealed = layout === undefined || placement.revealIfOpened === false
            ? undefined : findContentTab(layout, claim.contentId, claim.kind);
        if (replaced === undefined || replaced.id === revealed) {
            commit();
            return;
        }
        this.removeAfterCleanup(sessionId, replaced, commit);
    }
    /**
     * Close one tab of the mounted session; the sole docked guide remains open.
     * @param tabId - the tab to close.
     */
    close(tabId) {
        const { sessionId, actions } = this.require();
        if (this.adopted.has(sessionId)) {
            this.closeIn(sessionId, tabId);
            return;
        }
        actions.closeTab(sessionId, tabId);
    }
    /**
     * The active tab of the active pane.
     * @returns the record, or `undefined` with no mounted surface.
     */
    active() {
        const layout = this.mountedSurface()?.layout;
        if (layout === undefined)
            return undefined;
        const { activeTabId } = getPane(layout, layout.activePaneId);
        return Object.values(layout.tabs).find(tab => tab.id === activeTabId);
    }
    /**
     * Whether the column is currently showing its panel.
     * @returns `true` while expanded; `false` while collapsed or with no mounted surface.
     */
    isExpanded() {
        return this.mountedSurface()?.layout.expanded ?? false;
    }
    /** Collapse the column, or expand it and focus its active dock pane after rendering. */
    toggleExpanded() {
        const { sessionId, actions, openWithFocus } = this.require();
        openWithFocus(() => {
            actions.toggleExpanded(sessionId);
            const layout = this.mountedSurface()?.layout;
            return layout?.expanded ? activeDockPaneId(layout) : undefined;
        });
    }
    /**
     * Focus a tab and the pane holding it; a missing tab is left alone.
     * @param tabId - the tab to focus.
     */
    focus(tabId) {
        const { sessionId, actions } = this.require();
        if (this.mountedSurface()?.layout.tabs[tabId] === undefined)
            return;
        actions.focusTab(sessionId, tabId);
    }
    /**
     * Capture the page owning current DOM focus; outside focus never uses layout history.
     * @param element - explicit input target, including an embedding iframe; defaults to live document focus.
     * @returns current focused page identity, or undefined outside a visible sidebar page.
     */
    focusedTarget(element = document.activeElement) {
        const binding = this.binding;
        const surface = this.mountedSurface();
        return binding === undefined || surface === undefined ? undefined
            : sidebarTargetFromElement(element, binding.sessionId, surface.layout, tabId => this.tabDomain.occurrence(binding.sessionId, { id: tabId }));
    }
    /**
     * Choose a focused sidebar pane, or the mounted Session's active dock pane for an outside open.
     * @param element - live command input target; stale sidebar markup never falls back to another pane.
     * @returns captured target, or undefined without a mounted Session.
     */
    commandTarget(element = document.activeElement) {
        const focused = this.focusedTarget(element);
        if (focused !== undefined || element?.closest('[data-sidebar-right-session]'))
            return focused;
        const binding = this.binding;
        const layout = this.mountedSurface()?.layout;
        if (binding === undefined || layout === undefined)
            return undefined;
        const pane = getPane(layout, activeDockPaneId(layout));
        const tabId = pane.activeTabId;
        const held = tabId === undefined ? undefined : this.tabDomain.occurrence(binding.sessionId, { id: tabId });
        return { sessionId: binding.sessionId, paneId: pane.id, host: pane.host, tabId,
            occurrence: held, navigationRevision: held?.navigation.getSnapshot().revision };
    }
    /**
     * Open from a captured pane using the guide's replacement and floating placement rules.
     * @param kind - registered page kind.
     * @param target - captured live pane and optional page.
     */
    openTabFromTarget(kind, target) {
        if (!this.isTargetCurrent(target))
            return;
        this.require().openWithFocus(() => {
            const tab = target.tabId === undefined ? undefined : this.mountedSurface()?.layout.tabs[target.tabId];
            if (target.host === 'float' && tab?.kind === kind && this.tabs.get(kind)?.multiple !== true) {
                this.require().actions.setExpanded(target.sessionId, true);
                this.focus(tab.id);
            }
            else {
                this.openTab(kind, {
                    ...target.host === 'dock' ? { paneId: target.paneId } : {},
                    ...tab?.kind === 'guide' ? { replaceTab: tab.id } : {},
                });
            }
            return this.mountedSurface()?.layout.activePaneId;
        });
    }
    /**
     * Test explicit close eligibility without using the last selected page.
     * @param target - captured focused page.
     * @returns whether this current page can be removed or its sole guide pane collapsed.
     */
    canCloseTarget(target) {
        return this.isTargetCurrent(target) && target.tabId !== undefined;
    }
    /**
     * Remove a captured page through its resource cleanup handler, or collapse the sole docked guide.
     * Cleanup errors propagate and preserve the page.
     * @param target - page captured while resolving the command.
     * @returns closed after removal or collapse, unavailable without a page, or stale after identity changes.
     */
    closeTarget(target) {
        if (!this.isTargetCurrent(target))
            return 'stale';
        const surface = this.mountedSurface();
        if (surface === undefined || target.tabId === undefined)
            return 'unavailable';
        const tabId = target.tabId;
        const binding = this.require();
        binding.closeWithFocus(target.paneId, () => {
            if (canCloseTab(surface, tabId))
                this.close(tabId);
            else
                binding.actions.setExpanded(target.sessionId, false);
        });
        return 'closed';
    }
    /**
     * Check a captured target before acting, including reopened records and intervening navigation.
     * @param target - identity captured while resolving the input.
     * @returns whether the mounted Session, pane, tab lifetime and navigation still match.
     */
    isTargetCurrent(target) {
        if (this.binding?.sessionId !== target.sessionId)
            return false;
        const layout = this.mountedSurface()?.layout;
        const pane = layout?.nodes[target.paneId];
        if (pane?.kind !== 'pane' || pane.host !== target.host)
            return false;
        if (target.tabId === undefined)
            return pane.activeTabId === undefined;
        if (!pane.tabs.includes(target.tabId) || layout?.tabs[target.tabId] === undefined)
            return false;
        const held = this.tabDomain.occurrence(target.sessionId, { id: target.tabId });
        return held === target.occurrence && !held.signal.aborted
            && held.navigation.getSnapshot().revision === target.navigationRevision;
    }
    /**
     * Explain the same geometry and pane-budget rule used by the split control.
     * @param target - captured command or button target.
     * @returns a localizable block discriminator, or undefined when splitting is available.
     */
    splitBlock(target) {
        const surface = this.mountedSurface();
        if (surface === undefined || !this.isTargetCurrent(target))
            return 'stale';
        const { layout } = surface;
        if (target.host === 'float')
            return 'float';
        if (!layout.expanded)
            return 'collapsed';
        if (getPane(layout, target.paneId).tabs.length === 0)
            return 'empty';
        if (!canSplit(layout) || dockPaneIds(layout).length >= 2)
            return 'budget';
        if (!this.require().canSplitPane(target.paneId))
            return 'width';
        return undefined;
    }
    /**
     * Toggle the right panel's display mode through the same action as its chrome button.
     * @param target - captured dock pane; floating and stale targets are unchanged.
     */
    toggleFullscreen(target) {
        if (!this.isTargetCurrent(target) || target.host === 'float' || !this.isExpanded())
            return;
        const { sessionId, actions, autoFullscreen } = this.require();
        const fullscreen = autoFullscreen === true || this.mountedSurface()?.layout.mode === 'fullscreen';
        if (fullscreen && autoFullscreen === true)
            actions.setExpanded(sessionId, false);
        actions.setMode(sessionId, fullscreen ? 'push' : 'fullscreen');
    }
    /**
     * Split a docked pane to its right when the budget and the room rule allow.
     * @param paneId - the pane to split; defaults to the active docked pane.
     * @returns the new pane's id, or `undefined` when nothing was split.
     */
    split(paneId) {
        const { sessionId, actions, canSplitPane } = this.require();
        const layout = this.mountedSurface()?.layout;
        if (layout === undefined)
            return undefined;
        const target = paneId ?? activeDockPaneId(layout);
        const node = layout.nodes[target];
        if (node === undefined || node.kind !== 'pane' || node.host !== 'dock')
            return undefined;
        if (!canSplit(layout) || dockPaneIds(layout).length >= 2 || !canSplitPane(target))
            return undefined;
        let created;
        this.require().openWithFocus(() => {
            actions.splitPane(sessionId, target, (id) => { created = id; });
            return created;
        });
        return created;
    }
    /**
     * Take a docked tab out into a floating panel; a missing or floating tab is left alone.
     * @param tabId - the tab to float.
     * @param rect - the panel's rectangle; defaults to the cascade from the last panel.
     */
    float(tabId, rect) {
        const { sessionId, actions } = this.require();
        const layout = this.mountedSurface()?.layout;
        if (layout === undefined || layout.tabs[tabId] === undefined)
            return;
        if (findTabPane(layout, tabId).host !== 'dock')
            return;
        actions.floatTab(sessionId, tabId, rect);
    }
    /**
     * Return a floating panel's tab to the active docked pane; a missing or docked pane is left alone.
     * @param paneId - the floating pane.
     */
    dock(paneId) {
        const { sessionId, actions } = this.require();
        const node = this.mountedSurface()?.layout.nodes[paneId];
        if (node === undefined || node.kind !== 'pane' || node.host !== 'float')
            return;
        actions.unfloatPane(sessionId, paneId);
    }
    /**
     * Step the mounted session's surface back one intent.
     *
     * @internal Not part of the product: the sequence is an architectural fact
     * with no user-facing control yet. Kept reachable for tests.
     */
    _undo() {
        const { sessionId, actions } = this.require();
        actions.undo(sessionId);
    }
    /**
     * Step the mounted session's surface forward one intent.
     *
     * @internal See `_undo`.
     */
    _redo() {
        const { sessionId, actions } = this.require();
        actions.redo(sessionId);
    }
    /** The mounted session's surface; `undefined` without a seat or before its first open. */
    mountedSurface() {
        const { binding } = this;
        return binding === undefined ? undefined
            : this.adopted.get(binding.sessionId)?.store.getSnapshot().bySession[binding.sessionId] ?? binding.surfaces[binding.sessionId];
    }
    /**
     * The store actions a tab's own action on `sessionId` runs through: that
     * session's adopted store. `undefined` — nothing to act on — for a session
     * whose store was never minted or whose adoption was released.
     */
    actionsFor(sessionId) {
        return this.adopted.get(sessionId)?.store.actions;
    }
    require() {
        // Reads answer for the no-session case (there is nothing expanded), but a
        // write has no session to write to. Callers are UI gestures and tool
        // results, both of which belong to a session that is on screen.
        if (this.binding === undefined) {
            throw new Error('sidebarRight: no session surface is mounted');
        }
        return this.binding;
    }
}
//# sourceMappingURL=service.js.map