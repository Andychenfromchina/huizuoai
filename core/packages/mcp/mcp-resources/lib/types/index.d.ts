/**
 * Scoped MCP resource providers and the shared model-facing resource tools.
 *
 * @module @deepseek-ai/dsh-mcp-resources
 */
import { Service, type Context } from '@deepseek-ai/cordis';
import { type ScopeKey } from '@deepseek-ai/dsh-scope';
import type { JsonValue } from '@deepseek-ai/dsh-util-values';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { McpConnectionStatus } from './status.ts';
export type { McpConnectionStatus } from './status.ts';
/** Exact server-owned tool identity; public names are never parsed for authority. */
export interface McpToolGrant {
    readonly serverName: string;
    readonly toolName: string;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        mcpResources: McpResourceRuntime;
    }
}
/** One supported resource operation, with server-owned cursors and URIs. */
export type McpResourceRequest = {
    method: 'resources/list' | 'resources/templates/list';
    cursor?: string;
} | {
    method: 'resources/read';
    uri: string;
};
/** One configured server's resource access, owned by its MCP connection plugin. */
export interface McpResourceProvider {
    /** Sanitized current connection observation, without initiating discovery. */
    status?(): McpConnectionStatus;
    /** Exact identities of registrations this provider still owns. */
    tools?(): readonly {
        readonly publicName: string;
        readonly toolName: string;
    }[];
    /**
     * Run an operation against one live connection generation.
     * @param request - MCP resource method and parameters.
     * @param exec - caller identity and cancellation for this invocation.
     * @returns the protocol result as lossless JSON.
     */
    request(request: McpResourceRequest, exec: ToolExecution): Promise<JsonValue>;
}
/** Scoped resource access plus three tools shared by configured MCP servers. */
export declare class McpResourceRuntime extends Service {
    /** Tool registry required by the resource consumer. */
    static inject: string[];
    private readonly layers;
    /** Shared tool registrations outlive any one server's registering context. */
    private readonly selfCtx;
    private disposed;
    constructor(ctx: Context);
    /** Read the exact registration scope; inventory must never borrow an ancestor's server. */
    readStatus(server: string, scope?: ScopeKey): McpConnectionStatus | undefined;
    /**
     * Install an exact role policy and keep inherited MCP visibility synchronized.
     * Multiple policies intersect; disposing the last one leaves the scope denied.
     */
    authorizeTools(grants: readonly McpToolGrant[]): () => void;
    /** One service-owned mask per role survives unloading any grant-contributing plugin. */
    private ensureToolVisibility;
    /** Check the current role policy immediately before an MCP wire call. */
    canCall(scope: ScopeKey | undefined, server: string, toolName: string): boolean;
    /** Only a live provider's explicitly granted exact identity may expand an employee guard. */
    hasToolGrant(scope: ScopeKey | undefined, publicName: string): boolean;
    /** Current explicit grants projected through the caller-visible provider identities. */
    allowedToolNames(scope: ScopeKey | undefined): string[];
    private granted;
    /**
     * Register one server and expose resource tools while that scope has providers.
     * @param server - configured server name, unique in this scope.
     * @param provider - connection-owned resource operations.
     * @returns the effect disposer for this exact registration.
     */
    register(server: string, provider: McpResourceProvider): () => void;
    /** Own one scope's tools independently of its configured server plugins. */
    private registerTools;
    /** Resolve the caller-visible server before starting any network operation. */
    private request;
}
export default McpResourceRuntime;
//# sourceMappingURL=index.d.ts.map