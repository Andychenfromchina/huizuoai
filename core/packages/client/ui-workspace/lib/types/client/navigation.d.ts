/** Workspace archive and directory UI capability. */
import { Service, type Context } from '@deepseek-ai/cordis';
import type { ClientRemote, DirectoryListing, RemoteFailure } from '@deepseek-ai/dsh-api-remotes/client';
import type { ISessions, SessionTarget } from '@deepseek-ai/dsh-api-session-controller/client';
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots';
import type { IWorkspaces, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { RowToast } from './contract/slots.ts';
import type { WorkspaceViewStoreActions } from './stores.ts';
/** Transient access to one directory interaction; never a Host authorization result. */
export interface DirectoryAccess {
    readonly allowed: boolean;
    readonly ownerKey: string | null;
    readonly generation: string;
}
/** Workspace archive and directory operations consumed by Client UI domains. */
export interface UiWorkspace {
    /** Live directory access; an unconfigured generic workspace retains its directory flow. */
    readonly directoryAccess: HostObservable<DirectoryAccess>;
    /**
     * Bind the existing identity display to directory access. Detaching remains denied.
     * @param source - the owner's read-only projection.
     * @returns disposer for this provider lifetime.
     */
    registerDirectoryAccess(source: HostObservable<DirectoryAccess>): () => void;
    /** Park the previous account's Session drafts and clear selected UI before admitting a new owner. */
    rebindOwner(previousOwner: string, nextOwner: string): boolean;
    /**
     * Select a Session and show its Conversation as one UI navigation action.
     * @param target - known Session identity or durable direct-parent subagent address to display.
     * @param accepted - current signal from this layout's `beginNavigation`; omitting it runs leave guards.
     * @returns false for refused, expired or foreign navigation without replacing the main selection.
     */
    openSession(target: SessionTarget, accepted?: AbortSignal): boolean;
    /**
     * Connect a Workspace and open its Session unless a later navigation supersedes it.
     * @param workspaceId - target Workspace.
     * @param beforeOpen - optional synchronous preparation for the selected Session,
     * skipped after supersession; a throw aborts the open and releases the retained reference.
     * @returns completion; a superseded request may create a Session but does not open it.
     * @throws on failure; a refused creation is also shown through the Workspace
     * notice unless a later navigation or disposal superseded the request.
     */
    openWorkspace(workspaceId: WorkspaceId, beforeOpen?: (sessionId: SessionId) => void): Promise<void>;
    /**
     * Fork a Session without changing the current selection.
     * @param sessionId - source Session.
     * @returns completion after child creation and inherited-title increment.
     */
    forkSession(sessionId: SessionId): Promise<void>;
    /**
     * Resolve the reusable or newly created blank Session for a Workspace.
     * @param workspaceId - target Workspace.
     * @returns a Session already addressable through the Session Controller.
     */
    connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId>;
    /**
     * Start a New Session flow and navigate to its Session; a creation the Host
     * refuses is shown through the Workspace notice and leaves the selection as it was.
     * @param workspaceId - explicit target; absent inherits the current or most recent Workspace.
     */
    startSession(workspaceId?: WorkspaceId): boolean;
    /**
     * Archive a Session and clear it when it is the current selection.
     * @param sessionId - Session to archive.
     * @param options - `stopActivity` asks the Host to stop the Session's running work instead of refusing.
     */
    archiveSession(sessionId: SessionId, options?: {
        readonly stopActivity?: boolean;
    }): Promise<boolean | void>;
    /**
     * Unarchive a Session, restoring it to its recorded Workspace position.
     * @param sessionId - Session to unarchive.
     */
    unarchiveSession(sessionId: SessionId): Promise<void>;
    /**
     * Pin a Session on the Host, then lead it in its accounts' saved orders
     * (its Workspace group or Ungrouped, and the flat list). The order write
     * reads the memberships current at completion, so reorders that landed
     * while the Host call was pending keep their positions.
     * @param sessionId - Session to pin.
     */
    pinSession(sessionId: SessionId): Promise<void>;
    /**
     * Unpin a Session on the Host; saved positions stay as they are.
     * @param sessionId - Session to unpin.
     */
    unpinSession(sessionId: SessionId): Promise<void>;
    /**
     * Open the Host-native directory picker.
     * @returns the selected directory, or null when cancelled.
     */
    pickDirectory(): Promise<string | null>;
    /**
     * List one Host directory level.
     * @param path - directory path; absent selects the Host home.
     * @param signal - cancellation for a superseded scan.
     * @returns directory entries and breadcrumb ancestry.
     */
    listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>;
    /**
     * Create a child directory.
     * @param path - existing parent directory.
     * @param name - child directory name.
     * @returns created absolute path.
     */
    createDirectory(path: string, name: string): Promise<string>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        /** Cross-Controller Workspace navigation and directory UI capability. */
        uiWorkspace: UiWorkspace;
    }
}
declare module '@deepseek-ai/dsh-api-session-controller/client' {
    interface SessionReferenceSourceMap {
        /** Preserve an inactive account's Session input without selecting it as mainView. */
        accountDraft: unknown;
    }
}
/** Structured directory failure exposed to directory UI consumers. */
export declare class DirectoryBrowseError extends Error {
    readonly rpcError: RemoteFailure;
    readonly name = "DirectoryBrowseError";
    /** @param rpcError - Host directory business failure. */
    constructor(rpcError: RemoteFailure);
}
/** Implements Workspace archive and directory UI operations. */
declare class UiWorkspaceService extends Service implements UiWorkspace {
    private readonly directoryPicker;
    private readonly workspaces;
    private readonly sessions;
    private readonly view;
    private readonly notify;
    private readonly connecting;
    private readonly lifetime;
    private readonly selection;
    private mainReference;
    private accountOwner;
    private readonly parkedReferences;
    private directoryProvider;
    private directoryProviderGeneration;
    private readonly directoryListeners;
    private directorySnapshot;
    readonly directoryAccess: HostObservable<DirectoryAccess>;
    registerDirectoryAccess(source: HostObservable<DirectoryAccess>): () => void;
    private requireDirectoryAccess;
    rebindOwner(previousOwner: string, nextOwner: string): boolean;
    /**
     * @param ctx - Client root Context.
     * @param directoryPicker - the directory-picking Remote namespace.
     * @param workspaces - pure Workspace Controller.
     * @param sessions - pure Session Controller.
     * @param view - the browser's viewing-store write set (one instance shared with its registration).
     * @param notify - show one notice through the Workspace notice channel.
     */
    constructor(ctx: Context, directoryPicker: ClientRemote['directoryPicker'], workspaces: IWorkspaces, sessions: ISessions, view: Pick<WorkspaceViewStoreActions, 'pinSessionOrder'>, notify: (toast: RowToast) => void);
    connectWorkspace(workspaceId: WorkspaceId): Promise<SessionId>;
    private reuseOrCreateBlank;
    private reuseBlank;
    openSession(target: SessionTarget, accepted?: AbortSignal): boolean;
    openWorkspace(workspaceId: WorkspaceId, beforeOpen?: (sessionId: SessionId) => void): Promise<void>;
    private openWorkspaceAccepted;
    forkSession(sessionId: SessionId): Promise<void>;
    startSession(workspaceId?: WorkspaceId): boolean;
    archiveSession(sessionId: SessionId, options?: {
        readonly stopActivity?: boolean;
    }): Promise<boolean | void>;
    unarchiveSession(sessionId: SessionId): Promise<void>;
    pinSession(sessionId: SessionId): Promise<void>;
    unpinSession(sessionId: SessionId): Promise<void>;
    pickDirectory(): Promise<string | null>;
    listDirectory(path?: string, signal?: AbortSignal): Promise<DirectoryListing>;
    createDirectory(path: string, name: string): Promise<string>;
    private watchNavigation;
    private restoreSelection;
    private initializeDefaultWorkspace;
    /** @returns true when an archived current selection was cleared. */
    private clearArchivedCurrent;
    private clearMain;
    private replaceMain;
}
export { UiWorkspaceService };
//# sourceMappingURL=navigation.d.ts.map