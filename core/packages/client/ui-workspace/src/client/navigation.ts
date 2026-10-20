/** Workspace archive and directory UI capability. */

import { Service, type Context } from '@deepseek-ai/cordis'
import type { ClientRemote, DirectoryListing, RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client'
import type {
  ISessions,
  SessionCreateError,
  SessionReference,
  SessionTarget,
  SessionListState,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { RowToast } from './contract/slots.ts'
import { pinOrderAccounts, pinOrderSource } from './pin-order.ts'
import type { WorkspaceViewStoreActions } from './stores.ts'

interface MainSelection {
  readonly sessionId?: SessionId
  readonly subagentAddress?: SubagentAddress
}

/** Transient access to one directory interaction; never a Host authorization result. */
export interface DirectoryAccess {
  readonly allowed: boolean
  readonly ownerKey: string | null
  readonly generation: string
}

/** Workspace archive and directory operations consumed by Client UI domains. */
export interface UiWorkspace {
  /** Live directory access; an unconfigured generic workspace retains its directory flow. */
  readonly directoryAccess: HostObservable<DirectoryAccess>
  /**
   * Bind the existing identity display to directory access. Detaching remains denied.
   * @param source - the owner's read-only projection.
   * @returns disposer for this provider lifetime.
   */
  registerDirectoryAccess(source: HostObservable<DirectoryAccess>): () => void
  /** Park the previous account's Session drafts and clear selected UI before admitting a new owner. */
  rebindOwner(previousOwner: string, nextOwner: string): boolean
  /**
   * Select a Session and show its Conversation as one UI navigation action.
   * @param target - known Session identity or durable direct-parent subagent address to display.
   * @param accepted - current signal from this layout's `beginNavigation`; omitting it runs leave guards.
   * @returns false for refused, expired or foreign navigation without replacing the main selection.
   */
  openSession(target: SessionTarget, accepted?: AbortSignal): boolean
  /**
   * Connect a Workspace and open its Session unless a later navigation supersedes it.
   * @param workspaceId - target Workspace.
   * @param beforeOpen - optional synchronous preparation for the selected Session,
   * skipped after supersession; a throw aborts the open and releases the retained reference.
   * @returns completion; a superseded request may create a Session but does not open it.
   * @throws on failure; a refused creation is also shown through the Workspace
   * notice unless a later navigation or disposal superseded the request.
   */
  openWorkspace(workspaceId: WorkspaceId, beforeOpen?: (sessionId: SessionId) => void): Promise<void>
  /**
   * Fork a Session without changing the current selection.
   * @param sessionId - source Session.
   * @returns completion after child creation and inherited-title increment.
   */
  forkSession(sessionId: SessionId): Promise<void>
  /**
   * Resolve the reusable or newly created blank Session for a Workspace.
   * @param workspaceId - target Workspace.
   * @returns a Session already addressable through the Session Controller.
   */
  connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId>
  /**
   * Start a New Session flow and navigate to its Session; a creation the Host
   * refuses is shown through the Workspace notice and leaves the selection as it was.
   * @param workspaceId - explicit target; absent inherits the current or most recent Workspace.
   */
  startSession(workspaceId?: WorkspaceId): boolean
  /**
   * Archive a Session and clear it when it is the current selection.
   * @param sessionId - Session to archive.
   * @param options - `stopActivity` asks the Host to stop the Session's running work instead of refusing.
   */
  archiveSession(sessionId: SessionId, options?: { readonly stopActivity?: boolean }): Promise<boolean | void>
  /**
   * Unarchive a Session, restoring it to its recorded Workspace position.
   * @param sessionId - Session to unarchive.
   */
  unarchiveSession(sessionId: SessionId): Promise<void>
  /**
   * Pin a Session on the Host, then lead it in its accounts' saved orders
   * (its Workspace group or Ungrouped, and the flat list). The order write
   * reads the memberships current at completion, so reorders that landed
   * while the Host call was pending keep their positions.
   * @param sessionId - Session to pin.
   */
  pinSession(sessionId: SessionId): Promise<void>
  /**
   * Unpin a Session on the Host; saved positions stay as they are.
   * @param sessionId - Session to unpin.
   */
  unpinSession(sessionId: SessionId): Promise<void>
  /**
   * Open the Host-native directory picker.
   * @returns the selected directory, or null when cancelled.
   */
  pickDirectory(): Promise<string | null>
  /**
   * List one Host directory level.
   * @param path - directory path; absent selects the Host home.
   * @param signal - cancellation for a superseded scan.
   * @returns directory entries and breadcrumb ancestry.
   */
  listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>
  /**
   * Create a child directory.
   * @param path - existing parent directory.
   * @param name - child directory name.
   * @returns created absolute path.
   */
  createDirectory(path: string, name: string): Promise<string>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Cross-Controller Workspace navigation and directory UI capability. */
    uiWorkspace: UiWorkspace
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Preserve an inactive account's Session input without selecting it as mainView. */
    accountDraft: unknown
  }
}

/** Structured directory failure exposed to directory UI consumers. */
export class DirectoryBrowseError extends Error {
  override readonly name = 'DirectoryBrowseError'

  /** @param rpcError - Host directory business failure. */
  constructor(readonly rpcError: RemoteFailure) {
    super(`directory browse failed: ${rpcError.code}: ${rpcError.message}`)
  }
}

/** Implements Workspace archive and directory UI operations. */
class UiWorkspaceService extends Service implements UiWorkspace {
  private readonly connecting = new Map<WorkspaceId, Promise<SessionId>>()
  private readonly lifetime = new AbortController()
  private readonly selection = createSnapshotStore<MainSelection>(
    {}, { persist: { name: 'dsh.sessions.current' } },
  )
  private mainReference: SessionReference | undefined
  private accountOwner: string | null = null
  // Session scopes own text/attachment drafts. Keep their existing references
  // while another account is active; never migrate drafts into that account.
  private readonly parkedReferences = new Map<string, Map<SessionId, SessionReference>>()
  private directoryProvider: HostObservable<DirectoryAccess> | undefined
  private directoryProviderGeneration = 0
  private readonly directoryListeners = new Set<() => void>()
  private directorySnapshot: DirectoryAccess = { allowed: true, ownerKey: null, generation: '0' }
  readonly directoryAccess: HostObservable<DirectoryAccess> = {
    getSnapshot: () => {
      const view = this.directoryProvider?.getSnapshot()
      const generation = `${this.directoryProviderGeneration}:${view?.generation ?? 'detached'}`
      const allowed = view?.allowed ?? this.directoryProviderGeneration === 0
      const ownerKey = view?.ownerKey ?? null
      if (this.directorySnapshot.generation !== generation || this.directorySnapshot.allowed !== allowed || this.directorySnapshot.ownerKey !== ownerKey) {
        this.directorySnapshot = { allowed, ownerKey, generation }
      }
      return this.directorySnapshot
    },
    subscribe: listener => {
      this.directoryListeners.add(listener)
      return () => { this.directoryListeners.delete(listener) }
    },
  }

  registerDirectoryAccess(source: HostObservable<DirectoryAccess>): () => void {
    if (this.directoryProvider) throw new Error('directory access provider already registered')
    let access = this.directoryAccess.getSnapshot()
    this.directoryProvider = source
    const generation = ++this.directoryProviderGeneration
    const notify = (): void => {
      const next = this.directoryAccess.getSnapshot()
      if (next.allowed && next.ownerKey !== null) this.accountOwner = next.ownerKey
      if (next.generation !== access.generation || next.allowed !== access.allowed || next.ownerKey !== access.ownerKey) {
        this.ctx.layout.cancelNavigation()
      }
      access = next
      for (const listener of this.directoryListeners) listener()
    }
    const stop = source.subscribe(notify)
    notify()
    return () => {
      stop()
      if (generation !== this.directoryProviderGeneration) return
      this.directoryProvider = undefined
      this.directoryProviderGeneration++
      notify()
    }
  }

  private requireDirectoryAccess(expected = this.directoryAccess.getSnapshot()): DirectoryAccess {
    const current = this.directoryAccess.getSnapshot()
    if (!current.allowed || !expected.allowed || current.generation !== expected.generation || current.ownerKey !== expected.ownerKey) {
      throw new DOMException('Directory interaction expired', 'AbortError')
    }
    return current
  }

  rebindOwner(previousOwner: string, nextOwner: string): boolean {
    if (this.lifetime.signal.aborted || !previousOwner || !nextOwner || previousOwner === nextOwner
      || this.accountOwner !== previousOwner || this.directoryAccess.getSnapshot().allowed) return false
    const navigation = this.ctx.layout.beginNavigation()
    if (navigation === null || !this.ctx.layout.selectPanel(null, navigation)) return false
    const reference = this.mainReference
    if (reference !== undefined) {
      let parked = this.parkedReferences.get(previousOwner)
      if (!parked) { parked = new Map(); this.parkedReferences.set(previousOwner, parked) }
      // Park the existing generation without a read or open while access is
      // denied; uiSession selects from mainView retention.
      if (!parked.has(reference.sessionId)) parked.set(reference.sessionId,
        this.sessions.transfer(reference, 'accountDraft'))
      else reference.release()
    }
    this.mainReference = undefined
    this.selection.set({})
    this.connecting.clear()
    this.ctx.layout.closeRightbar()
    this.accountOwner = nextOwner
    return true
  }

  /**
   * @param ctx - Client root Context.
   * @param directoryPicker - the directory-picking Remote namespace.
   * @param workspaces - pure Workspace Controller.
   * @param sessions - pure Session Controller.
   * @param view - the browser's viewing-store write set (one instance shared with its registration).
   * @param notify - show one notice through the Workspace notice channel.
   */
  constructor(
    ctx: Context,
    private readonly directoryPicker: ClientRemote['directoryPicker'],
    private readonly workspaces: IWorkspaces,
    private readonly sessions: ISessions,
    private readonly view: Pick<WorkspaceViewStoreActions, 'pinSessionOrder'>,
    private readonly notify: (toast: RowToast) => void,
  ) {
    super(ctx, 'uiWorkspace')
    ctx.effect(() => {
      const stop = this.watchNavigation()
      return () => {
        stop()
        this.lifetime.abort()
        const reference = this.mainReference
        this.mainReference = undefined
        reference?.release()
        for (const parked of this.parkedReferences.values()) for (const entry of parked.values()) entry.release()
        this.parkedReferences.clear()
      }
    }, 'ui-workspace: Workspace navigation policy')
  }

  async connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId> {
    const workspace = this.workspaces.list.getSnapshot().items
      .find(item => item.workspaceId === workspaceId)
    if (workspace === undefined) {
      throw new Error(`uiWorkspace.connectWorkspace: unknown workspace ${workspaceId}`)
    }
    const inflight = this.connecting.get(workspaceId)
    if (inflight !== undefined) return inflight

    const attempt = this.reuseOrCreateBlank(workspace)
      .finally(() => { this.connecting.delete(workspaceId) })
    this.connecting.set(workspaceId, attempt)
    return attempt
  }

  private reuseOrCreateBlank(workspace: WorkspaceView): Promise<SessionId> {
    const archived = this.workspaces.list.getSnapshot().archivedSessionIds
    const sessions = this.sessions.list.getSnapshot()
    for (const id of sessions.ids) {
      const summary = sessions.byId[id]
      if (summary === undefined || !summary.blank || summary.cwd !== workspace.path
        || !workspace.sessionIds.includes(id) || archived.includes(id)) continue
      return this.reuseBlank(workspace.workspaceId, id)
    }
    return this.sessions.create({ workspaceId: workspace.workspaceId })
  }

  private async reuseBlank(workspaceId: WorkspaceId, sessionId: SessionId): Promise<SessionId> {
    try {
      return await this.sessions.create({ workspaceId, sessionId })
    } catch (error: unknown) {
      if (sessionCreateErrorOf(error)?.rpcError.code !== 'session/writer-held') throw error
      return this.sessions.create({ workspaceId })
    }
  }

  openSession(target: SessionTarget, accepted?: AbortSignal): boolean {
    if (!this.directoryAccess.getSnapshot().allowed) return false
    const navigation = accepted ?? this.ctx.layout.beginNavigation()
    if (navigation === null || navigation.aborted) return false
    return this.replaceMain(target, AbortSignal.any([navigation, this.lifetime.signal]), 'reveal', undefined, navigation)
  }

  async openWorkspace(workspaceId: WorkspaceId, beforeOpen?: (sessionId: SessionId) => void): Promise<void> {
    if (!this.directoryAccess.getSnapshot().allowed) return
    const navigation = this.ctx.layout.beginNavigation()
    if (navigation === null) return
    await this.openWorkspaceAccepted(workspaceId, navigation, beforeOpen)
  }

  private async openWorkspaceAccepted(workspaceId: WorkspaceId, accepted: AbortSignal, beforeOpen?: (sessionId: SessionId) => void): Promise<void> {
    const navigation = AbortSignal.any([accepted, this.lifetime.signal])
    if (navigation.aborted) return
    let sessionId: SessionId
    try {
      sessionId = await this.connectWorkspace(workspaceId)
    } catch (error: unknown) {
      // Reported here, not in connectWorkspace: startup restoration calls that
      // directly and stays console-only.
      if (!navigation.aborted) this.notify({ kind: 'createFailed', message: creationFailureMessage(error) })
      throw error
    }
    if (navigation.aborted) return
    this.replaceMain(sessionId, navigation, 'reveal', beforeOpen, accepted)
  }

  async forkSession(sessionId: SessionId): Promise<void> {
    await this.sessions.fork({ sessionId, increaseTitle: true })
  }

  startSession(workspaceId?: WorkspaceId): boolean {
    if (!this.directoryAccess.getSnapshot().allowed) return false
    const navigation = this.ctx.layout.beginNavigation()
    if (navigation === null) return false
    const workspace = this.workspaces.list.getSnapshot()
    const sessions = this.sessions.list.getSnapshot()
    const current = this.mainReference?.sessionId
    const currentWorkspaceId = current === undefined
      ? undefined
      : workspace.items.find(item => item.sessionIds.includes(current))?.workspaceId
    const recent = workspace.phase === 'ready' && sessions.phase === 'ready'
      ? recentWorkspace(workspace.items, sessions.byId)
      : undefined
    const target = workspaceId ?? currentWorkspaceId ?? recent
    if (target === undefined) {
      return this.clearMain(navigation)
    }
    void this.openWorkspaceAccepted(target, navigation).catch(
      (reason: unknown) => { console.warn('new session failed:', reason) },
    )
    return true
  }

  async archiveSession(sessionId: SessionId, options: { readonly stopActivity?: boolean } = {}): Promise<boolean | void> {
    const navigation = this.mainReference?.sessionId === sessionId ? this.ctx.layout.beginNavigation() : undefined
    if (navigation === null) return false
    await this.workspaces.archiveSession(sessionId, options)
    if (this.mainReference?.sessionId === sessionId) this.clearMain(navigation)
  }

  async unarchiveSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.unarchiveSession(sessionId)
  }

  async pinSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.pinSession(sessionId)
    const { items, pinnedSessionIds, archivedSessionIds } = this.workspaces.list.getSnapshot()
    this.view.pinSessionOrder(
      sessionId,
      pinOrderAccounts(items, sessionId),
      pinOrderSource(items, this.sessions.list.getSnapshot(), { pinnedSessionIds, archivedSessionIds }),
    )
  }

  async unpinSession(sessionId: SessionId): Promise<void> {
    await this.workspaces.unpinSession(sessionId)
  }

  async pickDirectory(): Promise<string | null> {
    const access = this.requireDirectoryAccess()
    const result = await this.directoryPicker.pick()
    this.requireDirectoryAccess(access)
    if (!result.ok) throw new Error(`directory picker failed: ${result.error.message}`)
    return result.value
  }

  async listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing> {
    const access = this.requireDirectoryAccess()
    const result = await this.directoryPicker.list(path, signal)
    this.requireDirectoryAccess(access)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  async createDirectory(path: string, name: string): Promise<string> {
    const access = this.requireDirectoryAccess()
    const result = await this.directoryPicker.createDirectory(path, name)
    this.requireDirectoryAccess(access)
    if (!result.ok) throw new DirectoryBrowseError(result.error)
    return result.value
  }

  private watchNavigation(): () => void {
    let initial: 'waiting' | 'connecting' | 'done' = 'waiting'
    let reconciling = false
    let pending = false
    const reconcileOnce = (): void => {
      if (this.lifetime.signal.aborted) return
      if (this.clearArchivedCurrent()) return
      if (!this.directoryAccess.getSnapshot().allowed) return
      const workspace = this.workspaces.list.getSnapshot()
      const sessions = this.sessions.list.getSnapshot()
      if (workspace.phase !== 'ready' || sessions.phase !== 'ready') return
      const current = this.mainReference
      if (current !== undefined && sessions.byId[current.sessionId] !== undefined
        && current.binding.session.getSnapshot().openState === 'cold') {
        this.replaceMain(this.selection.getSnapshot().subagentAddress ?? current.sessionId, this.lifetime.signal, 'preserve')
      }
      if (initial !== 'waiting') return
      if (this.mainReference !== undefined) {
        initial = 'done'
        return
      }
      initial = 'connecting'
      void this.restoreSelection(workspace, sessions).then(
        () => { initial = 'done' },
        (reason: unknown) => {
          if (this.lifetime.signal.aborted) return
          initial = 'waiting'
          console.warn('initial Session restoration failed:', reason)
        },
      )
    }

    const reconcile = (): void => {
      pending = true
      if (reconciling) return
      reconciling = true
      try {
        // Retaining or releasing a Session synchronously republishes the list.
        // Finish opening the current reference before reconciling that update.
        do {
          pending = false
          reconcileOnce()
        } while (pending && !this.lifetime.signal.aborted)
      } finally {
        reconciling = false
      }
    }

    const disposeWorkspaces = this.workspaces.list.subscribe(reconcile)
    const disposeSessions = this.sessions.list.subscribe(reconcile)
    reconcile()
    return () => {
      this.lifetime.abort()
      disposeSessions()
      disposeWorkspaces()
    }
  }

  private async restoreSelection(workspaces: WorkspaceSnapshot, sessions: SessionListState): Promise<void> {
    const saved = this.selection.getSnapshot()
    if (saved.subagentAddress !== undefined) {
      this.replaceMain(saved.subagentAddress, this.lifetime.signal, 'preserve')
      return
    }
    const summary = saved.sessionId === undefined ? undefined : sessions.byId[saved.sessionId]
    const workspace = summary === undefined ? undefined
      : workspaces.items.find(item => item.sessionIds.includes(summary.id))
    if (summary !== undefined && (!summary.blank || workspace === undefined)) {
      this.replaceMain(summary.id, this.lifetime.signal, 'preserve')
      return
    }
    const accepted = this.ctx.layout.beginNavigation()
    if (accepted === null) return
    const navigation = AbortSignal.any([accepted, this.lifetime.signal])
    let sessionId: SessionId | undefined
    if (summary !== undefined && workspace !== undefined && summary.cwd === workspace.path
      && !workspaces.archivedSessionIds.includes(summary.id)) {
      sessionId = await this.reuseBlank(workspace.workspaceId, summary.id)
    }
    let target = workspace?.workspaceId ?? recentWorkspace(workspaces.items, sessions.byId)
    if (target === undefined && workspaces.items.length === 0 && sessions.ids.length === 0) {
      const prepared = await this.initializeDefaultWorkspace(navigation)
      if (navigation.aborted) return
      target = prepared?.workspaceId
    }
    if (sessionId === undefined && target !== undefined) sessionId = await this.connectWorkspace(target)
    if (sessionId !== undefined && !navigation.aborted) {
      this.replaceMain(sessionId, navigation, 'preserve')
    }
  }

  private async initializeDefaultWorkspace(signal: AbortSignal): Promise<WorkspaceView | undefined> {
    try {
      return await this.workspaces.initializeDefault(signal)
    } catch (_error: unknown) {
      if (!signal.aborted) this.notify({ kind: 'defaultWorkspaceFailed' })
      return undefined
    }
  }

  /** @returns true when an archived current selection was cleared. */
  private clearArchivedCurrent(): boolean {
    const current = this.mainReference?.sessionId
    if (current === undefined
      || !this.workspaces.list.getSnapshot().archivedSessionIds.includes(current)) return false
    // A catalog invalidation is lifecycle cleanup, not a user leave request.
    // Preserve the active global panel and invalidate pending navigation without asking old editors.
    this.ctx.layout.cancelNavigation()
    this.clearMain(undefined, false)
    return true
  }

  private clearMain(navigation?: AbortSignal, reveal = true): boolean {
    const accepted = reveal ? navigation ?? this.ctx.layout.beginNavigation() : undefined
    if (accepted === null || accepted?.aborted) return false
    const previous = this.mainReference
    this.mainReference = undefined
    this.selection.set({})
    previous?.release()
    if (reveal) this.ctx.layout.selectPanel(null, accepted)
    return true
  }

  private replaceMain(
    target: SessionTarget,
    signal: AbortSignal,
    panel: 'reveal' | 'preserve',
    beforeOpen?: (sessionId: SessionId) => void,
    navigation?: AbortSignal,
  ): boolean {
    signal.throwIfAborted()
    const reference = this.sessions.retain(target, { source: 'mainView' })
    try {
      signal.throwIfAborted()
      beforeOpen?.(reference.sessionId)
      if (signal.aborted) {
        reference.release()
        return false
      }
      const subagentAddress = typeof target === 'string'
        ? this.sessions.subagentAddress(reference.sessionId)
        : target
      if (panel === 'reveal' && !this.ctx.layout.selectPanel(null, navigation)) {
        reference.release()
        return false
      }
      this.selection.set({
        sessionId: reference.sessionId,
        ...(subagentAddress === undefined ? {} : { subagentAddress }),
      })
    } catch (error: unknown) {
      reference.release()
      throw error
    }
    const previous = this.mainReference
    this.mainReference = reference
    previous?.release()
    return true
  }

}

/**
 * `error` as the Session Controller's creation failure, or undefined when it
 * is not one. Client plugin bundles do not share error-class identity, so the
 * name decides.
 */
function sessionCreateErrorOf(error: unknown): SessionCreateError | undefined {
  return error instanceof Error && error.name === 'SessionCreateError' ? error as SessionCreateError : undefined
}

/**
 * The words a failed Session creation is reported in: a Host refusal keeps its
 * stable code and message; any other failure keeps its own message.
 */
function creationFailureMessage(error: unknown): string {
  const refused = sessionCreateErrorOf(error)
  if (refused !== undefined) return `${refused.rpcError.code}: ${refused.rpcError.message}`
  return error instanceof Error ? error.message : String(error)
}

/** Stable tie-breaking follows Host Workspace order. */
function recentWorkspace(
  workspaces: readonly WorkspaceView[],
  sessions: SessionListState['byId'],
): WorkspaceId | undefined {
  let selected: WorkspaceId | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of workspaces) {
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = sessions[sessionId]
      if (session !== undefined) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY) latest = Date.parse(workspace.createdAt)
    if (selected === undefined || latest > selectedTime) {
      selected = workspace.workspaceId
      selectedTime = latest
    }
  }
  return selected
}

export { UiWorkspaceService }
