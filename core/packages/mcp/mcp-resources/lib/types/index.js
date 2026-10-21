/**
 * Scoped MCP resource providers and the shared model-facing resource tools.
 *
 * @module @deepseek-ai/dsh-mcp-resources
 */
import { Service } from '@deepseek-ai/cordis';
import { AnonymousEntries, createScope, NamedEntries, ScopedLayers, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import { registerResourceTools } from "./tools.js";
// A removed policy must not restore compatibility mode for a still-live scope,
// including while the resource service itself is replaced.
const requiredToolPolicies = new WeakSet();
class ResourceLayer {
    servers = new NamedEntries(name => new Error(`MCP resource server "${name}" is already registered in this scope`));
    disposeTools;
    grants = new AnonymousEntries();
    visibility;
    isEmpty() {
        return this.servers.isEmpty() && this.grants.isEmpty() && this.visibility === undefined;
    }
}
/** Scoped resource access plus three tools shared by configured MCP servers. */
export class McpResourceRuntime extends Service {
    /** Tool registry required by the resource consumer. */
    static inject = ['tools'];
    layers = new ScopedLayers(() => new ResourceLayer(), () => { this.selfCtx.emit('tools/change'); });
    /** Shared tool registrations outlive any one server's registering context. */
    selfCtx;
    disposed = false;
    constructor(ctx) {
        super(ctx, 'mcpResources');
        this.selfCtx = ctx;
        ctx.effect(() => () => { this.disposed = true; });
        ctx.inject(['systemPrompt'], (inner) => {
            inner.systemPrompt.section({
                name: 'mcp-resource-servers',
                order: inner.systemPrompt.getSectionOrder('MCP_SERVERS'),
                interpolate: false,
                text: ({ scope }) => {
                    const names = [...this.layers.merge(scope, layer => layer.servers).keys()].sort();
                    return names.length === 0 ? '' : '## MCP resource servers\n\n'
                        + 'Use list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names '
                        + `as the server argument: ${JSON.stringify(names)}.`;
                },
            });
        });
    }
    /** Read the exact registration scope; inventory must never borrow an ancestor's server. */
    readStatus(server, scope) {
        const layer = scope === undefined ? this.layers.global : this.layers.peek(scope);
        return layer?.servers.get(server)?.status?.();
    }
    /**
     * Install an exact role policy and keep inherited MCP visibility synchronized.
     * Multiple policies intersect; disposing the last one leaves the scope denied.
     */
    authorizeTools(grants) {
        const ctx = this.ctx;
        const scope = scopeOf(ctx);
        if (scope === undefined)
            throw new Error('MCP tool authorization requires an agent scope');
        requiredToolPolicies.add(scope);
        const compiled = new Map();
        if (!Array.isArray(grants))
            throw new Error('MCP tool grants must be an array of exact identities');
        for (const grant of grants) {
            if (grant === null || typeof grant !== 'object'
                || Object.keys(grant).some(key => key !== 'serverName' && key !== 'toolName')
                || typeof grant.serverName !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(grant.serverName)
                || typeof grant.toolName !== 'string' || !grant.toolName.length || /[\s*\u0000-\u001f\u007f]/u.test(grant.toolName)) {
                throw new Error('MCP tool grants require exact serverName and toolName');
            }
            let names = compiled.get(grant.serverName);
            if (names === undefined)
                compiled.set(grant.serverName, names = new Set());
            if (names.has(grant.toolName))
                throw new Error('Duplicate MCP tool grant');
            names.add(grant.toolName);
        }
        this.ensureToolVisibility(scope);
        return this.layers.effect(ctx, layer => layer.grants.append(compiled), { label: 'mcpResources.authorizeTools()' });
    }
    /** One service-owned mask per role survives unloading any grant-contributing plugin. */
    ensureToolVisibility(scope) {
        if (this.layers.peek(scope)?.visibility !== undefined)
            return;
        const owned = createScope(this.selfCtx, scope);
        const ctx = owned.ctx;
        this.layers.effect(ctx, layer => {
            layer.visibility = owned;
            return () => { layer.visibility = undefined; };
        }, { label: 'mcpResources.toolVisibilityOwner', notify: false });
        ctx.effect(function* () {
            let refreshing = false;
            let removeMask;
            let masked = '';
            const refresh = () => {
                if (refreshing)
                    return;
                refreshing = true;
                try {
                    const known = ctx.tools.knownNames(scope);
                    const allowed = new Set(this.allowedToolNames(scope));
                    const denied = new Set();
                    for (const provider of this.layers.merge(scope, layer => layer.servers).values()) {
                        for (const tool of provider.tools?.() ?? []) {
                            if (known.has(tool.publicName) && !allowed.has(tool.publicName))
                                denied.add(tool.publicName);
                        }
                    }
                    const names = [...denied].sort();
                    const signature = JSON.stringify(names);
                    if (signature === masked)
                        return;
                    // Install before lifting the old mask, so notification re-entry cannot broaden access.
                    const replacement = ctx.tools.restrict({ deny: names, includeOwn: true });
                    const previous = removeMask;
                    removeMask = replacement;
                    masked = signature;
                    previous?.();
                }
                finally {
                    refreshing = false;
                }
            };
            yield () => { refreshing = true; removeMask?.(); };
            yield ctx.on('tools/change', refresh);
            // A standing preset can outlive every contributing plugin; an actual
            // Agent has an explicit terminal event, which releases its retained mask.
            yield ctx.on('agent/disposed', ({ agent }) => {
                if (agent === scope)
                    return owned.rawDispose();
            });
            refresh();
        }.bind(this), 'mcpResources.toolVisibility');
    }
    /** Check the current role policy immediately before an MCP wire call. */
    canCall(scope, server, toolName) {
        const required = scopeChainOf(scope).filter(key => requiredToolPolicies.has(key));
        if (required.length === 0)
            return true;
        if (this.disposed)
            return false;
        const provider = this.layers.merge(scope, layer => layer.servers).get(server);
        if (provider?.status?.().state !== 'connected' || !provider.tools?.().some(tool => tool.toolName === toolName))
            return false;
        return this.granted(required, server, toolName);
    }
    /** Only a live provider's explicitly granted exact identity may expand an employee guard. */
    hasToolGrant(scope, publicName) {
        return this.allowedToolNames(scope).includes(publicName);
    }
    /** Current explicit grants projected through the caller-visible provider identities. */
    allowedToolNames(scope) {
        const required = scopeChainOf(scope).filter(key => requiredToolPolicies.has(key));
        if (required.length === 0 || this.disposed)
            return [];
        const names = new Set();
        for (const [server, provider] of this.layers.merge(scope, layer => layer.servers)) {
            if (provider.status?.().state !== 'connected')
                continue;
            for (const tool of provider.tools?.() ?? []) {
                if (this.granted(required, server, tool.toolName))
                    names.add(tool.publicName);
            }
        }
        return [...names];
    }
    granted(required, server, toolName) {
        return required.every(key => {
            const policies = this.layers.peek(key)?.grants;
            return policies !== undefined && !policies.isEmpty()
                && [...policies.values()].every(policy => policy.get(server)?.has(toolName) === true);
        });
    }
    /**
     * Register one server and expose resource tools while that scope has providers.
     * @param server - configured server name, unique in this scope.
     * @param provider - connection-owned resource operations.
     * @returns the effect disposer for this exact registration.
     */
    register(server, provider) {
        const ctx = this.ctx;
        const scope = scopeOf(ctx);
        const dispose = ctx.effect(function* () {
            let disposal;
            // Tools disappear synchronously; Cordis owns any pending scoped-fiber teardown.
            yield () => disposal;
            yield this.layers.effect(ctx, (layer) => {
                const first = layer.servers.isEmpty();
                const remove = layer.servers.insert(server, provider);
                try {
                    if (first)
                        layer.disposeTools = this.registerTools(scope);
                }
                catch (error) {
                    remove();
                    throw error;
                }
                return () => {
                    remove();
                    // oxlint-disable-next-line typescript/no-non-null-assertion -- successful provider registration owns the shared tools
                    if (layer.servers.isEmpty())
                        disposal = layer.disposeTools();
                };
            }, { label: `mcpResources.provider(${server})` });
        }.bind(this), `mcpResources.register(${server})`);
        // oxlint-disable-next-line typescript/no-misused-promises -- visibility cleanup is synchronous; Cordis retains pending fiber disposal
        return dispose;
    }
    /** Own one scope's tools independently of its configured server plugins. */
    registerTools(scope) {
        const ctx = this.selfCtx;
        return ctx.effect(function* () {
            let toolCtx = ctx;
            if (scope !== undefined) {
                const owned = createScope(ctx, scope);
                yield owned.rawDispose;
                toolCtx = owned.ctx;
            }
            yield registerResourceTools(toolCtx, (server, request, exec) => this.request(server, request, exec));
        }.bind(this), 'mcpResources.tools');
    }
    /** Resolve the caller-visible server before starting any network operation. */
    request(server, request, exec) {
        const provider = this.layers.merge(exec.agent, layer => layer.servers).get(server);
        if (!provider)
            throw new Error(`MCP resource server "${server}" is unavailable in this agent's scope`);
        return provider.request(request, exec);
    }
}
export default McpResourceRuntime;
//# sourceMappingURL=index.js.map