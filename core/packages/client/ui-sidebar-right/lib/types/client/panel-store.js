/** Root-owned presentation state for a business panel without a Session. */
import { defineStore } from '@deepseek-ai/dsh-client-store';
/** Create the root registration's panel store; no Session or persistence is involved. */
export function createSidebarRightPanelStore() {
    return defineStore({
        init: () => ({ panel: null, fullscreen: false }),
        actions: {
            open: (draft, key, title) => {
                if (draft.panel?.key === key)
                    return;
                draft.panel = { key, title };
                draft.fullscreen = false;
            },
            close: (draft) => { draft.panel = null; draft.fullscreen = false; },
            toggleFullscreen: (draft) => { draft.fullscreen = !draft.fullscreen; },
        },
    });
}
//# sourceMappingURL=panel-store.js.map