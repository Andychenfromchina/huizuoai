/** Shared settings viewing state for its mouse and command entry points. */
import type { SettingsNavigationTarget } from '@deepseek-ai/dsh-client-ui-settings/client';
import { type EngineStoreHandle } from '@deepseek-ai/dsh-client-store';
type State = {
    open: boolean;
    activeId: string | undefined;
    navigation: SettingsNavigationTarget | undefined;
};
type Actions = {
    open(draft: State): void;
    close(draft: State): void;
    select(draft: State, id: string): void;
    openSection(draft: State, id: string, target?: SettingsNavigationTarget): void;
};
/**
 * Declare the settings dialog state and its complete mutation API.
 * @returns one root-scoped store handle for the settings shell.
 */
export declare function createSettingsShellStore(): EngineStoreHandle<State, Actions>;
/** User-facing shell transitions; lifecycle cleanup uses the raw store actions. */
export declare function createSettingsNavigation(shell: ReturnType<ReturnType<typeof createSettingsShellStore>['create']>, beforeNavigation: (transition: 'open' | 'close' | 'select' | 'open-section') => boolean, hasSection: (id: string) => boolean): {
    requestOpen: () => boolean;
    requestClose: () => boolean;
    requestSelect: (id: string) => boolean;
    requestOpenSection: (id: string, target?: SettingsNavigationTarget) => boolean;
};
export {};
//# sourceMappingURL=shell-store.d.ts.map