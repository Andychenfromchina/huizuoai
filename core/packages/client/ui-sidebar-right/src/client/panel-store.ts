/** Root-owned presentation state for a business panel without a Session. */
import { defineStore } from '@deepseek-ai/dsh-client-store'

/** Identity and localized title of the one displayed business panel. */
export interface SidebarRightPanel {
  readonly key: string
  readonly title: string
}

/** Ephemeral view state; business drafts remain with their owning plugin. */
export interface SidebarRightPanelState {
  panel: SidebarRightPanel | null
  fullscreen: boolean
}

/** Create the root registration's panel store; no Session or persistence is involved. */
export function createSidebarRightPanelStore() {
  return defineStore({
    init: (): SidebarRightPanelState => ({ panel: null, fullscreen: false }),
    actions: {
      open: (draft: SidebarRightPanelState, key: string, title: string) => {
        if (draft.panel?.key === key) return
        draft.panel = { key, title }
        draft.fullscreen = false
      },
      close: (draft: SidebarRightPanelState) => { draft.panel = null; draft.fullscreen = false },
      toggleFullscreen: (draft: SidebarRightPanelState) => { draft.fullscreen = !draft.fullscreen },
    },
  })
}
