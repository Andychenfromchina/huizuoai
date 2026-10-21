import { observeSidebarFocus } from "./focus.js";
import { registerSidebarShortcuts } from "./shortcuts.js";
import { GuideBody } from "./tabs/guide/GuideBody.js";
import { GuideTitle } from "./tabs/guide/GuideTitle.js";
import { ExpandButton } from "./shell/ExpandButton.js";
import { RightbarSeat } from "./shell/SidebarRight.js";
import { RightbarRoot } from "./shell/RightbarRoot.js";
import { SidebarSessionViews } from "./session-views.js";
import { createSidebarRightController } from "./service.js";
import { SidebarRightTabRegistry } from "./tab-registry.js";
import { createSidebarRightStore } from "./stores.js";
import { createSidebarRightPanelStore } from "./panel-store.js";
import { en, zh } from "./locales.js";
import { GUIDE_ID, guideDefinition } from "./tabs/guide/definition.js";
import { guideTabInfoFactory, tabInfoFactory } from "./tab-info.js";
import { defaultSeed } from "./contract/seed.js";
/** This package's copy namespace. */
const NS = 'sidebarRight';
/** Required browser services: the slot registry, the frame's panel actions, copy, and the resource model. */
export const inject = ['slots', 'layout', 'locale', 'resources', 'sessions', 'uiSession', 'shortcuts'];
/**
 * Client plugin body: provide the registry and the navigation face, register the
 * panel seat and the rail seat over one store with their extension children, and
 * register the guide type through the same public two-stage path any other type
 * uses.
 * @param ctx - client root context carrying the slot registry, the frame's face, and copy.
 */
export function apply(ctx) {
    // The registry and the face it backs are built here, at apply's top level,
    // and never inside an effect. A registry other packages register into cannot
    // have an effect-internal scope as its host: `register()` adds an effect to
    // this fiber, and doing that from another plugin's apply while the effect is
    // still the active scope stalls browser boot with no error at all. The
    // template this follows (ui-conversation's definition registry) is built at
    // its own apply top level for the same reason.
    const t = ctx.locale.bind(NS);
    const tabs = new SidebarRightTabRegistry(ctx);
    const views = new SidebarSessionViews(ctx.sessions);
    ctx.effect(() => {
        const current = ctx.uiSession.adapter.current;
        const sync = () => { views.select(current.getSnapshot().key); };
        const unsubscribe = current.subscribe(sync);
        sync();
        return () => { unsubscribe(); views.dispose(); };
    }, 'ui-sidebar-right: retained Session views');
    const { controller, adopt, forget } = createSidebarRightController(tabs, (address, signal) => { ctx.resources.pin(address, signal); });
    const disposeRegistry = ctx.reflect.provide('sidebarRightTabs', tabs);
    const disposeService = ctx.reflect.provide('sidebarRight', controller);
    // Registered first, so it tears down last: the faces outlive every seat and
    // type that reaches for them. provide()'s disposer settles asynchronously;
    // teardown is synchronous fire-and-forget, matching ui-layout's root entry.
    // Unloading aborts every tab occurrence, which releases every pin.
    ctx.effect(() => () => {
        controller.tabDomain.dispose();
        void disposeService();
        void disposeRegistry();
    }, 'ui-sidebar-right: service faces');
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-sidebar-right: dictionaries');
    ctx.effect(() => registerSidebarShortcuts(ctx.shortcuts, controller, t, () => {
        void ctx.shortcuts.closeWindow().catch((error) => { console.error('Window close failed', error); });
    }), 'ui-sidebar-right: shortcuts');
    if (typeof document !== 'undefined')
        ctx.effect(() => observeSidebarFocus(document), 'ui-sidebar-right: focus');
    ctx.effect(() => {
        const handle = createSidebarRightStore(() => defaultSeed(tabs));
        // Each Session Context generation owns one Store. Background tab actions
        // use the latest adoption for that Session.
        const adoptions = new Map();
        const store = {
            ...handle,
            create: (scopeKey) => {
                const instance = handle.create(scopeKey);
                if (scopeKey !== undefined) {
                    const sessionId = scopeKey;
                    adoptions.get(sessionId)?.();
                    adoptions.set(sessionId, adopt(sessionId, instance));
                }
                return { ...instance, clearPersisted() {
                        instance.clearPersisted();
                        if (scopeKey !== undefined)
                            forget(scopeKey);
                    } };
            },
        };
        const panelHandle = createSidebarRightPanelStore();
        let releasePanelStore = () => { };
        const panelStore = {
            ...panelHandle,
            create: (scopeKey) => {
                const instance = panelHandle.create(scopeKey);
                releasePanelStore();
                releasePanelStore = controller.adoptPanelStore(instance, key => ctx.slots.entries('rightbar.panel').some(entry => entry.options.key === key));
                return instance;
            },
        };
        const layout = ctx.layout;
        const injected = {
            syncPresentation({ shown, track, fullscreen }) {
                if (shown)
                    layout.openRightbar(track, fullscreen);
                else
                    layout.closeRightbar();
            },
            bindService: binding => controller.bind(binding),
            splitPane: (paneId) => { controller.split(paneId); },
            toggleFullscreen: () => { const target = controller.commandTarget(); if (target !== undefined)
                controller.toggleFullscreen(target); },
            openTab: (kind, options) => { controller.openTab(kind, options); },
            hooks: {
                shortcuts: ctx.shortcuts.catalog,
                tabTypes: { subscribe: listener => tabs.subscribe(listener), getSnapshot: () => tabs.entries() },
            },
        };
        const disposeTypes = [tabs.register(guideDefinition(t))];
        const disposeSeat = ctx.slots.inject('rightbar', function* () {
            yield ctx.slots.register({
                name: 'rightbar', locale: NS, store: panelStore,
                children: { 'rightbar.session': { kind: 'single', scope: 'session' }, 'rightbar.panel': { kind: 'keyed', scope: 'root' } },
                inject: () => ({
                    hooks: { views: views.source },
                    mountView: reference => views.mount(reference),
                    bindPanelHost: host => controller.bindPanelHost(host),
                    closePanel: key => controller.closePanel(key),
                    togglePanelFullscreen: panel => controller.togglePanelFullscreen(panel),
                    syncPresentation: injected.syncPresentation,
                }),
            }, RightbarRoot);
            yield ctx.slots.register({
                name: 'rightbar.session',
                locale: NS,
                children: {
                    'sidebar.right.pane.tab': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: tabInfoFactory } } },
                    'sidebar.right.pane.tab.title': { kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: tabInfoFactory } } },
                    'sidebar.right.tab.menu.item': { kind: 'list', scope: 'session' },
                },
                store,
                inject: (sessionId) => ({
                    ...injected,
                    closeTab: (tabId) => {
                        try {
                            controller.closeIn(sessionId, tabId);
                        }
                        catch (error) {
                            console.error('Sidebar tab close failed:', error);
                        }
                    },
                    keyedHooks: { tabNavigation: key => controller.tabDomain.occurrence(sessionId, { id: key }).navigation },
                    occurrence: tab => controller.tabDomain.occurrence(sessionId, tab),
                }),
            }, RightbarSeat);
        });
        const disposePanels = ctx.slots.subscribe('rightbar.panel', () => {
            controller.retainPanels(new Set(ctx.slots.entries('rightbar.panel').map(entry => entry.options.key)));
        });
        // The expand button shares the panel's store: it only needs to know whether
        // the panel is expanded, and to ask for it to be. The header's corner seat
        // is its own place, past the utilities, so showing and hiding it moves
        // nothing else in the row.
        const disposeExpand = ctx.slots.inject('conversation.session.header.corner', () => ctx.slots.register({
            name: 'conversation.session.header.corner',
            locale: NS,
            store,
            inject: () => ({ hooks: { shortcuts: ctx.shortcuts.catalog } }),
        }, ExpandButton));
        // Stage two for the guide: it declares the chain child it hosts and reads
        // the registry's entry boxes, which an ordinary type has no reason to do.
        const guideInjected = {
            hooks: {
                shortcuts: ctx.shortcuts.catalog,
                guideEntries: { subscribe: listener => tabs.subscribe(listener), getSnapshot: () => tabs.guide() },
            },
        };
        const disposeGuide = ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: GUIDE_ID,
            children: {
                'sidebar.right.tab.guide.entry': {
                    kind: 'keyed', scope: 'session', inject: { hooks: { tabInfo: guideTabInfoFactory } },
                },
                'sidebar.right.tab.guide': {
                    kind: 'chain', scope: 'session', inject: { hooks: { tabInfo: guideTabInfoFactory } },
                },
            },
            inject: () => guideInjected,
        }, GuideBody));
        const disposeGuideTitle = ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({ name: 'sidebar.right.pane.tab.title', key: GUIDE_ID }, GuideTitle));
        return () => {
            disposeGuideTitle();
            disposeGuide();
            disposeExpand();
            disposePanels();
            disposeSeat();
            releasePanelStore();
            for (const dispose of disposeTypes.reverse())
                dispose();
            for (const release of adoptions.values())
                release();
            adoptions.clear();
        };
    }, 'ui-sidebar-right: seats and shipped tab type');
}
//# sourceMappingURL=index.js.map