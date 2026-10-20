/** Root-scoped controller for the right Sidebar's Session content. */
import { useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import type { HostObservable, InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime, PropsStore } from '@deepseek-ai/dsh-client-ui-slots'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SidebarSessionViewSnapshot } from '../session-views.ts'
import type { createSidebarRightPanelStore, SidebarRightPanel } from '../panel-store.ts'
import type { SidebarRightPanelHost } from '../service.ts'
import type { SidebarRightPresentation } from './SidebarRight.tsx'
import { GlobalPanel } from './GlobalPanel.tsx'
import type {} from '../contract/slots.ts'
import css from './SidebarRight.module.css'

/** Root-only retained Session targets and their committed mount lifetimes. */
export interface RightbarRootInjected {
  readonly hooks: { readonly views: HostObservable<readonly SidebarSessionViewSnapshot[]> }
  readonly mountView: (reference: SessionReference) => () => void
  readonly bindPanelHost: (host: SidebarRightPanelHost) => () => void
  readonly closePanel: (key?: string) => boolean
  readonly togglePanelFullscreen: (panel: SidebarRightPanel) => void
  readonly syncPresentation: (presentation: SidebarRightPresentation) => void
}

type RootProps = PropsRuntime<'rightbar'> & PropsRenderSlots<'rightbar.session' | 'rightbar.panel'> & InjectFace<RightbarRootInjected>
  & PropsStore<ReturnType<typeof createSidebarRightPanelStore>> & PropsLocale<'sidebarRight'>

function SessionView({ view, visible, SessionProvider, renderSlot, mountView, width, viewportWidth, canShow }:
  Pick<RootProps, 'SessionProvider' | 'renderSlot' | 'mountView' | 'width' | 'viewportWidth' | 'canShow'>
  & { readonly view: SidebarSessionViewSnapshot; readonly visible: boolean }) {
  useLayoutEffect(() => mountView(view.reference), [mountView, view.reference])
  const active = visible && view.selected
  return <div className={css.session} hidden={!active} data-sidebar-right-session={view.sessionId}>
    <SessionProvider session={view.reference}>
      {renderSlot('rightbar.session', { width, viewportWidth, canShow, active, retainTab: view.retainTab })}
    </SessionProvider>
  </div>
}

/**
 * Keep independent Session subtrees and hide those outside the selected Conversation.
 * @param props - frame geometry, view targets and the authorized Session renderer.
 * @returns the foreground and retained background Sidebars.
 */
export function RightbarRoot({ usePanelInfo, useViews, useStore, bindPanelHost, ...props }: RootProps) {
  const conversationVisible = usePanelInfo(info => info.activePanelId === null)
  const views = useViews(value => value)
  const panel = useStore(state => state.panel)
  const fullscreen = useStore(state => state.fullscreen)
  const panelRef = useRef<HTMLElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => bindPanelHost({ automaticFullscreen: () => props.viewportWidth < 768 || !props.canShow,
    sessionAvailable: () => conversationVisible && views.some(view => view.selected), commit(change, focus) {
    const before = document.activeElement
    const wasInside = panelRef.current?.contains(before) === true
    if (focus && !wasInside && before instanceof HTMLElement) returnFocus.current = before
    flushSync(change)
    if (focus) {
      if (!panelRef.current?.contains(document.activeElement)) panelRef.current?.focus({ preventScroll: true })
    } else if (wasInside && returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true })
  } }), [bindPanelHost, props.viewportWidth, props.canShow, conversationVisible, views])
  return <>
    {views.map(view => <SessionView key={view.sessionId} {...props} view={view} visible={conversationVisible && panel === null} />)}
    {panel && <GlobalPanel {...props} panel={panel} fullscreen={fullscreen} panelRef={panelRef} />}
  </>
}
