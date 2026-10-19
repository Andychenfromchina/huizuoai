import type { ReactNode } from 'react';
import type { PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots';
import type { createLayoutStore } from './stores.ts';
/** Full composed props: runtime share + child-slot render share + store share. */
export type AppFrameProps = PropsRuntime<'root'> & PropsRenderSlots<'sidebar' | 'main' | 'rightbar' | 'shell.overlay' | 'shell.leading' | 'shell.access'> & PropsStore<ReturnType<typeof createLayoutStore>> & PropsLocale<'common'>;
/** Subscribe to the main key without subscribing the column frame to each panel id. */
export declare function MainPanel({ usePanelInfo, renderSlot }: Pick<PropsRuntime<'root'>, 'usePanelInfo'> & PropsRenderSlots<'main'>): import("react").JSX.Element;
/** The three-column frame (see module doc). */
export declare function AppFrame(props: AppFrameProps): ReactNode;
//# sourceMappingURL=AppFrame.d.ts.map