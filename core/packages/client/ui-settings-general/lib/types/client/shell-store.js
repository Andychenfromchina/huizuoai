import { defineStore } from '@deepseek-ai/dsh-client-store';
/**
 * Declare the settings dialog state and its complete mutation API.
 * @returns one root-scoped store handle for the settings shell.
 */
export function createSettingsShellStore() {
    return defineStore({
        init: () => ({ open: false, activeId: undefined, navigation: undefined }),
        actions: {
            open: (d) => { d.open = true; },
            close: (d) => { d.open = false; d.activeId = undefined; d.navigation = undefined; },
            select: (d, id) => { d.activeId = id; d.navigation = undefined; },
            openSection: (d, id, target) => { d.activeId = id; d.navigation = target; d.open = true; },
        },
    });
}
/** User-facing shell transitions; lifecycle cleanup uses the raw store actions. */
export function createSettingsNavigation(shell, beforeNavigation, hasSection) {
    return {
        requestOpen: () => {
            if (shell.getSnapshot().open)
                return true;
            if (!beforeNavigation('open'))
                return false;
            shell.actions.open();
            return true;
        },
        requestClose: () => {
            if (!shell.getSnapshot().open)
                return true;
            if (!beforeNavigation('close'))
                return false;
            shell.actions.close();
            return true;
        },
        requestSelect: (id) => {
            if (!hasSection(id))
                return false;
            if (shell.getSnapshot().activeId === id)
                return true;
            if (!beforeNavigation('select'))
                return false;
            shell.actions.select(id);
            return true;
        },
        requestOpenSection: (id, target) => {
            if (!hasSection(id))
                return false;
            if (!beforeNavigation('open-section'))
                return false;
            shell.actions.openSection(id, target);
            return true;
        },
    };
}
//# sourceMappingURL=shell-store.js.map