/** Reuse Session ownership for navigation; local Workspace folders remain shared. */
import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import { type CapturedSessionAccess } from '@deepseek-ai/dsh-session-query';
import type { WorkspaceFollowFrame, WorkspaceView } from './types.ts';
/** Filters account-owned Session identities without changing the local folder registry. */
export declare class WorkspaceMemberAccess {
    private readonly ctx;
    private readonly scope;
    private required;
    /** @param ctx - Host containing the existing Session query and membership owners. */
    constructor(ctx: Context);
    /** @returns a captured account boundary, or no restriction on non-member Hosts. */
    capture(signal?: AbortSignal): CapturedSessionAccess | undefined;
    /** Resolve the optional provider across plugin fibers; member reads fail closed if absent. */
    private query;
    /** Authorize an exact mutation target before invoking the registry. */
    requireSession(access: CapturedSessionAccess | undefined, id: SessionId): Promise<void>;
    /** @returns current-owner identities; an undefined set preserves non-member behavior. */
    ids(access: CapturedSessionAccess | undefined, signal?: AbortSignal): Promise<Set<SessionId> | undefined>;
    /** Filter each frame after its await, never forwarding a previous account's queued data. */
    follow(source: AsyncIterable<WorkspaceFollowFrame>, signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>;
}
/** Project Session navigation to the current member; keep existing array ownership detached. */
export declare function memberSessionIds(values: readonly SessionId[], allowed: Set<SessionId> | undefined): SessionId[];
/** Local folders are OS-user resources; their contained conversations are member-owned. */
export declare function memberWorkspace(value: WorkspaceView, allowed: Set<SessionId> | undefined): WorkspaceView;
//# sourceMappingURL=member-access.d.ts.map