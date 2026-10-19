import { Service } from "@deepseek-ai/cordis";
import { AnonymousEntries, NamedEntries, ScopedLayers, createScope, scopeChainOf, scopeOf } from "@deepseek-ai/dsh-scope";
import { defineTool } from "@deepseek-ai/dsh-tools";
//#region lib/types/render.js
/**
* Resource-result projection keeps binary payloads out of model history.
*
* @module @deepseek-ai/dsh-mcp-resources
*/
/**
* Render resource JSON while retaining raw binary data only for programmatic callers.
* @param server - configured server attribution.
* @param value - canonical resource result.
* @returns attributed text with binary payload descriptions.
*/
function renderResourceResult(server, value) {
	return [{
		type: "text",
		text: `MCP server: ${server}\n${JSON.stringify(value, (key, item) => {
			if (key === "blob" && typeof item === "string") return `[binary resource: ${item.length} base64 characters; available to programmatic callers]`;
			return item;
		})}`
	}];
}
//#endregion
//#region lib/types/tools.js
/**
* Three shared tools adapt model arguments to scoped resource operations.
*
* @module @deepseek-ai/dsh-mcp-resources
*/
const listParameters = {
	server: {
		type: "string",
		required: true,
		description: "Configured MCP server name."
	},
	cursor: {
		type: "string",
		description: "Continuation cursor returned by this server."
	}
};
const output = {
	schema: { type: "json" },
	render: (args, value) => renderResourceResult(args.server, value)
};
/**
* Register resource operations in the consumer's tool scope.
* @param ctx - context owning the tool registrations.
* @param request - caller-aware resource operation.
* @returns the effect disposer that removes all three tools synchronously.
*/
function registerResourceTools(ctx, request) {
	return ctx.effect(function* () {
		yield ctx.tools.register(defineTool({
			name: "list_mcp_resources",
			description: "List resources available from an MCP server.",
			parameters: listParameters,
			output,
			execute: (args, exec) => request(args.server, {
				method: "resources/list",
				...args.cursor === void 0 ? {} : { cursor: args.cursor }
			}, exec)
		}));
		yield ctx.tools.register(defineTool({
			name: "list_mcp_resource_templates",
			description: "List parameterized resource URI templates from an MCP server.",
			parameters: listParameters,
			output,
			execute: (args, exec) => request(args.server, {
				method: "resources/templates/list",
				...args.cursor === void 0 ? {} : { cursor: args.cursor }
			}, exec)
		}));
		yield ctx.tools.register(defineTool({
			name: "read_mcp_resource",
			description: "Read an MCP resource by URI from the named server. Use a listed URI or an expanded resource template.",
			parameters: {
				server: listParameters.server,
				uri: {
					type: "string",
					required: true,
					description: "Resource URI to read."
				}
			},
			output,
			execute: (args, exec) => request(args.server, {
				method: "resources/read",
				uri: args.uri
			}, exec)
		}));
	}, "mcpResources.resourceTools");
}
//#endregion
//#region lib/types/index.js
/**
* Scoped MCP resource providers and the shared model-facing resource tools.
*
* @module @deepseek-ai/dsh-mcp-resources
*/
const requiredToolPolicies = /* @__PURE__ */ new WeakSet();
var ResourceLayer = class {
	servers = new NamedEntries((name) => /* @__PURE__ */ new Error(`MCP resource server "${name}" is already registered in this scope`));
	disposeTools;
	grants = new AnonymousEntries();
	visibility;
	isEmpty() {
		return this.servers.isEmpty() && this.grants.isEmpty() && this.visibility === void 0;
	}
};
/** Scoped resource access plus three tools shared by configured MCP servers. */
var McpResourceRuntime = class extends Service {
	/** Tool registry required by the resource consumer. */
	static inject = ["tools"];
	layers = new ScopedLayers(() => new ResourceLayer(), () => {
		this.selfCtx.emit("tools/change");
	});
	/** Shared tool registrations outlive any one server's registering context. */
	selfCtx;
	disposed = false;
	constructor(ctx) {
		super(ctx, "mcpResources");
		this.selfCtx = ctx;
		ctx.effect(() => () => {
			this.disposed = true;
		});
		ctx.inject(["systemPrompt"], (inner) => {
			inner.systemPrompt.section({
				name: "mcp-resource-servers",
				order: inner.systemPrompt.getSectionOrder("MCP_SERVERS"),
				interpolate: false,
				text: ({ scope }) => {
					const names = [...this.layers.merge(scope, (layer) => layer.servers).keys()].sort();
					return names.length === 0 ? "" : `## MCP resource servers

Use list_mcp_resources, list_mcp_resource_templates, or read_mcp_resource with one of these names as the server argument: ${JSON.stringify(names)}.`;
				}
			});
		});
	}
	/** Read the exact registration scope; inventory must never borrow an ancestor's server. */
	readStatus(server, scope) {
		return (scope === void 0 ? this.layers.global : this.layers.peek(scope))?.servers.get(server)?.status?.();
	}
	/**
	* Install an exact role policy and keep inherited MCP visibility synchronized.
	* Multiple policies intersect; disposing the last one leaves the scope denied.
	*/
	authorizeTools(grants) {
		const ctx = this.ctx;
		const scope = scopeOf(ctx);
		if (scope === void 0) throw new Error("MCP tool authorization requires an agent scope");
		requiredToolPolicies.add(scope);
		const compiled = /* @__PURE__ */ new Map();
		if (!Array.isArray(grants)) throw new Error("MCP tool grants must be an array of exact identities");
		for (const grant of grants) {
			if (grant === null || typeof grant !== "object" || Object.keys(grant).some((key) => key !== "serverName" && key !== "toolName") || typeof grant.serverName !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(grant.serverName) || typeof grant.toolName !== "string" || !grant.toolName.length || /[\s*\u0000-\u001f\u007f]/u.test(grant.toolName)) throw new Error("MCP tool grants require exact serverName and toolName");
			let names = compiled.get(grant.serverName);
			if (names === void 0) compiled.set(grant.serverName, names = /* @__PURE__ */ new Set());
			if (names.has(grant.toolName)) throw new Error("Duplicate MCP tool grant");
			names.add(grant.toolName);
		}
		this.ensureToolVisibility(scope);
		return this.layers.effect(ctx, (layer) => layer.grants.append(compiled), { label: "mcpResources.authorizeTools()" });
	}
	/** One service-owned mask per role survives unloading any grant-contributing plugin. */
	ensureToolVisibility(scope) {
		if (this.layers.peek(scope)?.visibility !== void 0) return;
		const owned = createScope(this.selfCtx, scope);
		const ctx = owned.ctx;
		this.layers.effect(ctx, (layer) => {
			layer.visibility = owned;
			return () => {
				layer.visibility = void 0;
			};
		}, {
			label: "mcpResources.toolVisibilityOwner",
			notify: false
		});
		ctx.effect(function* () {
			let refreshing = false;
			let removeMask;
			let masked = "";
			const refresh = () => {
				if (refreshing) return;
				refreshing = true;
				try {
					const known = ctx.tools.knownNames(scope);
					const allowed = new Set(this.allowedToolNames(scope));
					const denied = /* @__PURE__ */ new Set();
					for (const provider of this.layers.merge(scope, (layer) => layer.servers).values()) for (const tool of provider.tools?.() ?? []) if (known.has(tool.publicName) && !allowed.has(tool.publicName)) denied.add(tool.publicName);
					const names = [...denied].sort();
					const signature = JSON.stringify(names);
					if (signature === masked) return;
					const replacement = ctx.tools.restrict({
						deny: names,
						includeOwn: true
					});
					const previous = removeMask;
					removeMask = replacement;
					masked = signature;
					previous?.();
				} finally {
					refreshing = false;
				}
			};
			yield () => {
				refreshing = true;
				removeMask?.();
			};
			yield ctx.on("tools/change", refresh);
			yield ctx.on("agent/disposed", ({ agent }) => {
				if (agent === scope) return owned.rawDispose();
			});
			refresh();
		}.bind(this), "mcpResources.toolVisibility");
	}
	/** Check the current role policy immediately before an MCP wire call. */
	canCall(scope, server, toolName) {
		const required = scopeChainOf(scope).filter((key) => requiredToolPolicies.has(key));
		if (required.length === 0) return true;
		if (this.disposed) return false;
		const provider = this.layers.merge(scope, (layer) => layer.servers).get(server);
		if (provider?.status?.().state !== "connected" || !provider.tools?.().some((tool) => tool.toolName === toolName)) return false;
		return this.granted(required, server, toolName);
	}
	/** Only a live provider's explicitly granted exact identity may expand an employee guard. */
	hasToolGrant(scope, publicName) {
		return this.allowedToolNames(scope).includes(publicName);
	}
	/** Current explicit grants projected through the caller-visible provider identities. */
	allowedToolNames(scope) {
		const required = scopeChainOf(scope).filter((key) => requiredToolPolicies.has(key));
		if (required.length === 0 || this.disposed) return [];
		const names = /* @__PURE__ */ new Set();
		for (const [server, provider] of this.layers.merge(scope, (layer) => layer.servers)) {
			if (provider.status?.().state !== "connected") continue;
			for (const tool of provider.tools?.() ?? []) if (this.granted(required, server, tool.toolName)) names.add(tool.publicName);
		}
		return [...names];
	}
	granted(required, server, toolName) {
		return required.every((key) => {
			const policies = this.layers.peek(key)?.grants;
			return policies !== void 0 && !policies.isEmpty() && [...policies.values()].every((policy) => policy.get(server)?.has(toolName) === true);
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
		return ctx.effect(function* () {
			let disposal;
			yield () => disposal;
			yield this.layers.effect(ctx, (layer) => {
				const first = layer.servers.isEmpty();
				const remove = layer.servers.insert(server, provider);
				try {
					if (first) layer.disposeTools = this.registerTools(scope);
				} catch (error) {
					remove();
					throw error;
				}
				return () => {
					remove();
					if (layer.servers.isEmpty()) disposal = layer.disposeTools();
				};
			}, { label: `mcpResources.provider(${server})` });
		}.bind(this), `mcpResources.register(${server})`);
	}
	/** Own one scope's tools independently of its configured server plugins. */
	registerTools(scope) {
		const ctx = this.selfCtx;
		return ctx.effect(function* () {
			let toolCtx = ctx;
			if (scope !== void 0) {
				const owned = createScope(ctx, scope);
				yield owned.rawDispose;
				toolCtx = owned.ctx;
			}
			yield registerResourceTools(toolCtx, (server, request, exec) => this.request(server, request, exec));
		}.bind(this), "mcpResources.tools");
	}
	/** Resolve the caller-visible server before starting any network operation. */
	request(server, request, exec) {
		const provider = this.layers.merge(exec.agent, (layer) => layer.servers).get(server);
		if (!provider) throw new Error(`MCP resource server "${server}" is unavailable in this agent's scope`);
		return provider.request(request, exec);
	}
};
//#endregion
export { McpResourceRuntime, McpResourceRuntime as default };
