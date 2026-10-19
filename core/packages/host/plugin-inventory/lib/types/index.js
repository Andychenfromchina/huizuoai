/** Read-only projection of the current Cordis Loader plugin entries. */
var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { scopeOf } from '@deepseek-ai/dsh-scope';
import { TypertRemoteService, Remote } from '@deepseek-ai/dsh-typert-protocol';
/**
 * Brand an existing Loader-tree entry id at the owning boundary.
 * @param value - the entry id as the Loader tree spells it.
 * @returns the same id as the inventory's branded entry id.
 */
export function pluginEntryId(value) {
    return value;
}
/** Runtime mirror: FiberState is a cross-package const enum. */
const FIBER_STATE = {
    PENDING: 0,
    LOADING: 1,
    ACTIVE: 2,
    FAILED: 3,
    DISPOSED: 4,
    UNLOADING: 5,
};
/** Complete public projection of Cordis Fiber states. */
const FIBER_PHASE = {
    [FIBER_STATE.PENDING]: 'pending',
    [FIBER_STATE.LOADING]: 'loading',
    [FIBER_STATE.ACTIVE]: 'active',
    [FIBER_STATE.FAILED]: 'failed',
    [FIBER_STATE.DISPOSED]: null,
    [FIBER_STATE.UNLOADING]: 'unloading',
};
/** Remote-only service exposing the Loader's current non-group entry state. */
let PluginInventoryGateway = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _list_decorators;
    return class PluginInventoryGateway extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _list_decorators = [Remote('list')];
            __esDecorate(this, null, _list_decorators, { kind: "method", name: "list", static: false, private: false, access: { has: obj => "list" in obj, get: obj => obj.list }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        static inject = ['loader'];
        constructor(ctx) {
            super(ctx, 'pluginInventory');
            __runInitializers(this, _instanceExtraInitializers);
        }
        /**
         * Read the Loader directly on every call. Cordis's internal plugin/status
         * events already maintain Entry.fiber and Fiber.state, so a second cache
         * would only add another lifecycle truth to keep synchronized.
         *
         * When an agent-preset roster is composed, the snapshot also carries each
         * preset's composition rows, because those rows — not the Loader's own
         * entries — are where a deployment that mounts the roster runs its
         * model-facing plugins.
         * @returns Current non-group Loader entries in Loader order, with optional display metadata
         * and MCP observations, plus per-preset compositions when a roster is composed.
         */
        async list() {
            return readPluginInventory(this.ctx);
        }
    };
})();
export { PluginInventoryGateway };
export default PluginInventoryGateway;
/** Retain only literal public connection identifiers; never evaluate configuration expressions. */
function mcpIdentifiers(config) {
    const object = config !== null && typeof config === 'object' && !Array.isArray(config) ? config : undefined;
    const name = object !== undefined && Object.hasOwn(object, 'serverName') ? Reflect.get(object, 'serverName') : undefined;
    const transport = object !== undefined && Object.hasOwn(object, 'transport') ? Reflect.get(object, 'transport') : undefined;
    return {
        serverName: typeof name === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(name) ? name : null,
        transport: transport === 'stdio' || transport === 'streamable-http' ? transport : null,
    };
}
/** Project the connection owner's public fields without carrying provider-added properties. */
function statusView(status) {
    if (status === undefined)
        return null;
    return {
        ownerId: status.ownerId,
        state: status.state,
        generation: status.generation,
        toolCount: status.toolCount,
        resourcesSupported: status.resourcesSupported,
        connectedAt: status.connectedAt,
        disconnectedAt: status.disconnectedAt,
        lastErrorCode: status.lastErrorCode,
        lastCall: status.lastCall === null ? null : {
            generation: status.lastCall.generation,
            outcome: status.lastCall.outcome,
            startedAt: status.lastCall.startedAt,
            completedAt: status.lastCall.completedAt,
            errorCode: status.lastCall.errorCode,
        },
    };
}
/** Read current Loader entries, exact-scope MCP observations, and optional preset compositions.
 * @param ctx Context with the Loader service.
 * @returns Current inventory with optional display metadata and no separate runtime cache.
 */
export async function readPluginInventory(ctx) {
    const observedAt = Date.now();
    const entries = [];
    const servers = [];
    const resources = ctx.get('mcpResources');
    const packages = ctx.get('pluginPackages');
    for (const entry of ctx.loader.entries()) {
        if (entry.options.group)
            continue;
        const base = entry.parent.tree.ctx.baseUrl;
        const meta = base === undefined ? undefined : packages?.metaOf(entry.options.name, base);
        const row = {
            entryId: pluginEntryId(entry.id),
            moduleName: entry.options.name,
            enabled: !entry.disabled,
            fiberPhase: entry.fiber === undefined ? null : FIBER_PHASE[entry.fiber.state],
            ...meta === undefined ? {} : { meta },
        };
        entries.push(row);
        if (entry.options.name === '@deepseek-ai/dsh-mcp-client') {
            const identifiers = mcpIdentifiers(entry.options.config);
            // A pending or failed duplicate name must not borrow the active entry's provider.
            const status = row.enabled && row.fiberPhase === 'active' && entry.fiber !== undefined && identifiers.serverName !== null
                ? resources?.readStatus(identifiers.serverName, scopeOf(entry.fiber.ctx))
                : undefined;
            servers.push({
                entryId: row.entryId, ...identifiers, enabled: row.enabled, fiberPhase: row.fiberPhase,
                status: statusView(status),
            });
        }
    }
    const mcp = {
        supported: true, scope: 'host-loader', observedAt,
        resourceServiceAvailable: resources !== undefined, servers,
    };
    const presets = ctx.get('agentPresets');
    const management = ctx.get('pluginManager') === undefined ? {} : { managementAvailable: true };
    if (presets === undefined)
        return { entries, mcp, ...management };
    const agentPresets = (await presets.compositionInventory()).map(composition => ({
        ...composition,
        rows: composition.rows.map(({ fiberState, ...row }) => {
            const meta = ctx.baseUrl === undefined ? undefined : packages?.metaOf(row.moduleName, ctx.baseUrl);
            return {
                ...row,
                fiberPhase: fiberState === undefined ? null : FIBER_PHASE[fiberState],
                ...meta === undefined ? {} : { meta },
            };
        }),
    }));
    return { entries, agentPresets, mcp, ...management };
}
//# sourceMappingURL=index.js.map