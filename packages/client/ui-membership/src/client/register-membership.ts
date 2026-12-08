/** Native safe-display consumers; ROOT remains the sole Host identity producer. */
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { Context } from '@deepseek-ai/cordis'
import { createMembershipViewStore, type MemberAccountInjected, type MemberPage } from './membership.ts'
import { MemberAccess } from './MemberLogin.tsx'
import { MemberAccount } from './MemberAccount.tsx'
import { MemberFee } from './MemberFee.tsx'
import { MemberSurface, MemberBrandMark, MemberBrandName } from './MemberSurface.tsx'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
const memberPanelId = 'membership' as MainPanelId
import { MembershipSessionDisplay } from './session-display.ts'
import { MemberReads } from './member-reads.ts'

/** Register member UI using the existing shell and account seats.
 * @param ctx - Sidebar plugin's declared slots service context.
 */
export function registerMembershipSlots(ctx: Context): void {
  // Share the root view-store between the account menu and member center.
  const connection = ctx.get('connection') as ConnectionHandle
  const display = new MembershipSessionDisplay(ctx, (previousOwner, nextOwner) => {
    const workspace = ctx.get('uiWorkspace')
    if (!workspace) return false
    return workspace.rebindOwner(previousOwner, nextOwner)
  })
  ctx.provide('modelDirectoryAccess', display.directoryAccess)
  ctx.inject(['configForms'], (scoped) => {
    scoped.effect(() => {
      let settingsOwner: string | null = null
      const readMemberSettings = (): void => {
        const access = display.directoryAccess.getSnapshot()
        const owner = access.allowed ? access.ownerKey : null
        if (owner === settingsOwner) return
        settingsOwner = owner
        // The first settings read can precede membership admission on cold start.
        if (owner !== null) void scoped.configForms.refresh()
      }
      const unsubscribe = display.directoryAccess.subscribe(readMemberSettings)
      readMemberSettings()
      return unsubscribe
    }, 'membership: restore settings on verified access')
  })
  ctx.inject(['workspaces', 'sessions'], (scoped) => {
    scoped.effect(() => {
      const synchronize = (): void => {
        const { allowed, ownerKey } = display.directoryAccess.getSnapshot()
        scoped.workspaces.setReadAccess(allowed)
        scoped.sessions.setReadAccess(allowed, ownerKey)
      }
      const unsubscribe = display.directoryAccess.subscribe(synchronize)
      synchronize()
      return () => { unsubscribe(); scoped.workspaces.setReadAccess(false); scoped.sessions.setReadAccess(false) }
    }, 'membership: verified list access')
  })
  ctx.inject(['uiWorkspace'], (scoped) => {
    scoped.effect(() => scoped.uiWorkspace.registerDirectoryAccess(display.directoryAccess), 'membership: directory access')
  })
  ctx.inject(['modelDirectories'], (scoped) => {
    scoped.effect(() => {
      const synchronize = (): void => {
        const { allowed, ownerKey, generation } = display.directoryAccess.getSnapshot()
        scoped.modelDirectories.setReadAccess(allowed, ownerKey, generation)
      }
      const unsubscribe = display.directoryAccess.subscribe(synchronize)
      synchronize()
      return () => { unsubscribe(); scoped.modelDirectories.setReadAccess(false, null, 'disposed') }
    }, 'membership: verified model access')
  })
  const reads = new MemberReads(ctx, display)
  const readActions = {
    loadManualCredits: reads.loadManualCredits.bind(reads),
    enter: reads.enter.bind(reads),
    loadLedger: reads.loadLedger.bind(reads),
    nextPage: reads.nextPage.bind(reads),
    selectDetail: reads.selectDetail.bind(reads),
    closeDetail: reads.closeDetail.bind(reads),
    loadNotifications: reads.loadNotifications.bind(reads),
    refreshTurn: reads.refreshTurn.bind(reads),
    loadTurnRequest: reads.loadTurnRequest.bind(reads),
    nextTurnPage: reads.nextTurnPage.bind(reads),
    closeTurn: reads.closeTurn.bind(reads),
  }
  const memberActions = {
    getSavedLoginChoices: display.getSavedLoginChoices.bind(display),
    recoverUsage: display.recoverUsage.bind(display),
    checkConnection: (memberId: string, revision: number) => ctx.remote.membership.checkConnection(memberId, revision),
    recheck: display.recheck.bind(display),
    cancelLogin: display.cancelLogin.bind(display),
    loginPassword: display.loginPassword.bind(display),
    loginSaved: display.loginSaved.bind(display),
    forgetSavedAccount: display.forgetSavedAccount.bind(display),
    requestSms: display.requestSms.bind(display),
    login: display.login.bind(display),
    refresh: display.refresh.bind(display),
    logout: display.logout.bind(display),
  }
  ctx.effect(() => {
    const disposeEvent = ctx.remote.$on('membership-session/display-updated', (event) => { display.changed(event.revision, event) })
    const disposeReset = ctx.on('connection/reset', () => { display.reset() })
    const disposeConnection = connection.state.subscribe(() => { if(connection.state.getSnapshot()!=='connected')display.disconnect() })
    void display.load()
    return () => { disposeEvent(); disposeReset(); disposeConnection(); reads.dispose(); display.dispose() }
  }, 'membership: safe Host display')
  const handle = createMembershipViewStore()
  const instance = handle.create()
  const store: typeof handle = { ...handle, create: () => instance }
  function openMemberPanel(page: MemberPage | 'switchAccount', expectedOwner?: string): boolean {
    const session = display.source.getSnapshot()
    const owner = session.display.identity?.memberId ?? null
    if (page === 'switchAccount' && (!owner || owner !== expectedOwner || session.display.status !== 'authenticated'
        || session.busy || session.recovery || session.observedIdentityChange)) return false
    const navigation = ctx.layout.beginNavigation()
    if (navigation === null) return false
    reads.closeTurn()
    instance.actions.open(page, owner)
    return ctx.layout.selectPanel(memberPanelId, navigation)
  }
  ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'membership.turn-requests', locale: 'membership',
    inject: sessionId => ({
      hooks: { membership: display.source },
      openTurn: (query, identity, focus) => {
        const current = display.source.getSnapshot().display
        if (query.sessionId !== sessionId || current.status !== 'authenticated'
          || current.identity?.memberId !== identity.memberId || current.revision !== identity.revision) return
        const navigation = ctx.layout.beginNavigation()
        if (navigation === null) return
        // openTurn validates and captures the original query before its first await.
        // The focus comes from the failure card: this is an explicit click, not a refresh.
        void reads.openTurn(query, identity, focus ?? null, true)
        const selected = reads.source.getSnapshot().turn
        if (selected.status !== 'loading' || !selected.query || selected.query.sessionId !== sessionId
          || selected.query.turnStartSeq !== query.turnStartSeq) return
        instance.actions.open('ledger', identity.memberId)
        ctx.layout.selectPanel(memberPanelId, navigation)
      },
    }),
  }, MemberFee))
  ctx.slots.inject('shell.access', () => ctx.slots.register({
    name: 'shell.access', locale: 'membership',
    inject: () => ({ hooks: { membership: display.source }, memberActions }),
  }, MemberAccess))
  ctx.slots.inject('sidebar.account', () => ctx.slots.register({
    name: 'sidebar.account', locale: 'membership', store,
    // The framework binds one safe Host projection to both account and main entries.
    inject: (): MemberAccountInjected => ({
      hooks: { membership: display.source }, memberActions,
      openPanel: openMemberPanel,
      openAccountSwitch: expectedOwner => openMemberPanel('switchAccount', expectedOwner),
      openBusinessPanel: id => ctx.layout.selectPanel(id as MainPanelId),
    }),
  }, MemberAccount))
  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: 'membership', locale: 'membership', store,
    inject: () => ({
      hooks: { membership: display.source, memberReads: reads.source },
      memberActions,
      readActions,
      closePanel: () => {
        const navigation = ctx.layout.beginNavigation()
        if (navigation === null) return
        reads.closeTurn()
        instance.actions.close()
        ctx.layout.selectPanel(null, navigation)
      },
    }),
  }, MemberSurface))
  ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register({ name: 'sidebar.brand.mark', priority: -10 }, MemberBrandMark))
  ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register({ name: 'sidebar.brand.name', priority: -10, locale: 'membership' }, MemberBrandName))
}
