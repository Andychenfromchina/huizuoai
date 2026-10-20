/** Shared settings viewing state for its mouse and command entry points. */
import type { SettingsNavigationTarget } from '@deepseek-ai/dsh-client-ui-settings/client'
import { defineStore, type EngineStoreHandle } from '@deepseek-ai/dsh-client-store'

type State = { open: boolean; activeId: string | undefined; navigation: SettingsNavigationTarget | undefined }
type Actions = {
  open(draft: State): void
  close(draft: State): void
  select(draft: State, id: string): void
  openSection(draft: State, id: string, target?: SettingsNavigationTarget): void
}

/**
 * Declare the settings dialog state and its complete mutation API.
 * @returns one root-scoped store handle for the settings shell.
 */
export function createSettingsShellStore(): EngineStoreHandle<State, Actions> {
  return defineStore({
    init: (): State => ({ open: false, activeId: undefined as string | undefined, navigation: undefined as SettingsNavigationTarget | undefined }),
    actions: {
      open: (d) => { d.open = true },
      close: (d) => { d.open = false; d.activeId = undefined; d.navigation = undefined },
      select: (d, id: string) => { d.activeId = id; d.navigation = undefined },
      openSection: (d, id: string, target?: SettingsNavigationTarget) => { d.activeId = id; d.navigation = target; d.open = true },
    },
  })
}

/** User-facing shell transitions; lifecycle cleanup uses the raw store actions. */
export function createSettingsNavigation(
  shell: ReturnType<ReturnType<typeof createSettingsShellStore>['create']>,
  beforeNavigation: (transition: 'open' | 'close' | 'select' | 'open-section') => boolean,
  hasSection: (id: string) => boolean,
) {
  return {
      requestOpen: (): boolean => {
        if (shell.getSnapshot().open) return true
        if (!beforeNavigation('open')) return false
        shell.actions.open()
        return true
      },
      requestClose: (): boolean => {
        if (!shell.getSnapshot().open) return true
        if (!beforeNavigation('close')) return false
        shell.actions.close()
        return true
      },
      requestSelect: (id: string): boolean => {
        if (!hasSection(id)) return false
        if (shell.getSnapshot().activeId === id) return true
        if (!beforeNavigation('select')) return false
        shell.actions.select(id)
        return true
      },
      requestOpenSection: (id: string, target?: SettingsNavigationTarget): boolean => {
        if (!hasSection(id)) return false
        if (!beforeNavigation('open-section')) return false
        shell.actions.openSection(id, target)
        return true
      },
    }
}
