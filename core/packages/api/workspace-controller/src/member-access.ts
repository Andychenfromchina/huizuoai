/** Reuse Session ownership for navigation; local Workspace folders remain shared. */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { SessionAccessScope, type CapturedSessionAccess } from '@deepseek-ai/dsh-session-query'
import type { WorkspaceFollowFrame, WorkspaceView } from './types.ts'

/** Filters account-owned Session identities without changing the local folder registry. */
export class WorkspaceMemberAccess {
  private readonly scope: SessionAccessScope
  private required = false

  /** @param ctx - Host containing the existing Session query and membership owners. */
  constructor(private readonly ctx: Context) {
    this.scope = new SessionAccessScope(ctx)
  }

  /** @returns a captured account boundary, or no restriction on non-member Hosts. */
  capture(signal?: AbortSignal): CapturedSessionAccess | undefined {
    const serviceName: string = 'membershipSession'
    if (this.ctx.get(serviceName) !== undefined) this.required = true
    return this.required ? this.scope.capture(signal) : undefined
  }

  /** Resolve the optional provider across plugin fibers; member reads fail closed if absent. */
  private query(): Context['sessionQuery'] {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) throw new Error('Workspace member access requires sessionQuery')
    return query
  }

  /** Authorize an exact mutation target before invoking the registry. */
  async requireSession(access: CapturedSessionAccess | undefined, id: SessionId): Promise<void> {
    if (!access) return
    access.assertCurrent()
    using observation = await this.query().observeSession(id, { projectionMode: 'none' })
    access.assertCurrent(observation.header)
  }

  /** @returns current-owner identities; an undefined set preserves non-member behavior. */
  async ids(access: CapturedSessionAccess | undefined, signal?: AbortSignal): Promise<Set<SessionId> | undefined> {
    if (!access) return undefined
    access.assertCurrent()
    const records = await this.query().listSessions(signal)
    access.assertCurrent()
    return new Set(records.filter(record => access.belongsTo(record.header)).map(record => record.header.id))
  }

  /** Filter each frame after its await, never forwarding a previous account's queued data. */
  async *follow(source: AsyncIterable<WorkspaceFollowFrame>, signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame> {
    const access = this.capture(signal)
    for await (const frame of source) {
      const ids = await this.ids(access, signal)
      switch (frame.type) {
        case 'baseline': yield { ...frame, value: {
          items: frame.value.items.map(item => memberWorkspace(item, ids)),
          archivedSessionIds: memberSessionIds(frame.value.archivedSessionIds, ids),
          pinnedSessionIds: memberSessionIds(frame.value.pinnedSessionIds, ids),
        } }; break
        case 'upsert': yield { ...frame, workspace: memberWorkspace(frame.workspace, ids) }; break
        case 'archived': yield { ...frame, archivedSessionIds: memberSessionIds(frame.archivedSessionIds, ids) }; break
        case 'pinned': yield { ...frame, pinnedSessionIds: memberSessionIds(frame.pinnedSessionIds, ids) }; break
        default: yield frame
      }
    }
  }
}

/** Project Session navigation to the current member; keep existing array ownership detached. */
export function memberSessionIds(values: readonly SessionId[], allowed: Set<SessionId> | undefined): SessionId[] {
  return values.filter(id => allowed === undefined || allowed.has(id))
}

/** Local folders are OS-user resources; their contained conversations are member-owned. */
export function memberWorkspace(value: WorkspaceView, allowed: Set<SessionId> | undefined): WorkspaceView {
  return { ...value, sessionIds: memberSessionIds(value.sessionIds, allowed) }
}
