window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-client-ui-settings-plugin-inventory",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react_jsx_runtime = require("react/jsx-runtime");
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		//#region ../../preset/agent-preset-registry/src/display.ts
		const BUILT_IN_PRESET_KEYS = {
			standard: {
				name: "presetStandardName",
				description: "presetStandardDescription"
			},
			ptc: {
				name: "presetPtcName",
				description: "presetPtcDescription"
			},
			minimal: {
				name: "presetMinimalName",
				description: "presetMinimalDescription"
			},
			cordis: {
				name: "presetCordisName",
				description: "presetCordisDescription"
			}
		};
		/**
		* Whether a roster row is one of the shipped presets whose copy the dictionaries carry.
		* A shipped preset publishes no `name`; a declaration that names itself owns its copy.
		* @param preset - roster row.
		* @returns true for a shipped preset id without a published name.
		*/
		function isBuiltInPreset(preset) {
			return preset.name === void 0 && BUILT_IN_PRESET_KEYS[preset.id] !== void 0;
		}
		/**
		* Resolve preset display copy without making user-authored metadata translatable.
		* @param preset - roster row whose copy is being rendered.
		* @param t - active locale lookup covering {@link BuiltInPresetCopyKey}.
		* @returns localized copy for a known shipped preset, otherwise declaration metadata.
		*/
		function presetDisplayText(preset, t) {
			const keys = isBuiltInPreset(preset) ? BUILT_IN_PRESET_KEYS[preset.id] : void 0;
			if (keys !== void 0) return {
				name: t(keys.name),
				description: t(keys.description)
			};
			return {
				name: preset.name ?? preset.id,
				...preset.description === void 0 ? {} : { description: preset.description }
			};
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-plugin-inventory/src/client/PluginInventorySettingsTab.module.css.mjs
		const css = "._8WGqZW_section{width:100%;max-width:760px;color:var(--dsw-alias-label-primary);flex-direction:column;gap:14px;display:flex}._8WGqZW_mcp{border-top:.5px solid var(--dsw-alias-border-l2);flex-direction:column;gap:10px;padding-top:14px;display:flex}._8WGqZW_mcp p{margin:0}._8WGqZW_mcpSummary{color:var(--dsw-alias-label-secondary);margin-left:auto;font-size:12px;line-height:18px}._8WGqZW_mcpBody:not([hidden]){flex-direction:column;align-items:stretch;gap:10px;font-size:13px;line-height:20px;display:flex}._8WGqZW_mcpBody>button{align-self:flex-start}._8WGqZW_mcpServers{flex-direction:column;gap:10px;margin:0;padding:0;list-style:none;display:flex}._8WGqZW_mcpServer{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);overflow-wrap:anywhere;min-width:0;padding:12px 14px}._8WGqZW_jumpLink:disabled{cursor:default;color:var(--dsw-alias-label-tertiary)}._8WGqZW_catalogHeading h3,._8WGqZW_status,._8WGqZW_failure p{margin:0}._8WGqZW_status,._8WGqZW_failure{color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px}._8WGqZW_failure{color:var(--dsw-alias-state-error-primary);align-items:center;gap:10px;display:flex}._8WGqZW_statusWithDot{align-items:center;gap:6px;display:inline-flex}._8WGqZW_failure button{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;background:0 0;padding:4px 10px}._8WGqZW_catalog{flex-direction:column;gap:12px;display:flex}._8WGqZW_search{width:100%;color:var(--dsw-alias-label-tertiary);align-items:center;display:flex;position:relative}._8WGqZW_search>svg{pointer-events:none;position:absolute;left:12px}._8WGqZW_search input{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-1);width:100%;height:36px;color:var(--dsw-alias-label-primary);font:inherit;outline:none;padding:0 34px 0 36px;font-size:13px}._8WGqZW_search input::placeholder{color:var(--dsw-alias-label-tertiary)}._8WGqZW_search input:focus-visible{border-color:var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary)) 18%, transparent)}._8WGqZW_catalogHeading{align-items:baseline;gap:7px;padding:0 2px;display:flex}._8WGqZW_catalogHeading h3{font-size:13px;font-weight:600;line-height:20px}._8WGqZW_catalogHeading span{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;font-size:12px;line-height:18px}._8WGqZW_cards{grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;gap:10px;margin:0;padding:0;list-style:none;display:grid}._8WGqZW_card{border:.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill);min-width:0;overflow:hidden}._8WGqZW_card[data-open=true]{border-color:var(--dsw-alias-border-l3)}._8WGqZW_cardContent{box-sizing:border-box;width:100%;min-height:52px;color:inherit;font:inherit;text-align:left;cursor:pointer;background:0 0;border:0;flex-direction:column;align-items:stretch;padding:12px 14px;display:flex}._8WGqZW_cardContent:hover,._8WGqZW_card[data-open=true]>._8WGqZW_cardContent{background:var(--dsw-alias-interactive-bg-hover)}._8WGqZW_cardContent:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}._8WGqZW_cardMainRow{justify-content:space-between;align-items:center;gap:12px;min-width:0;display:flex}._8WGqZW_cardTitle,._8WGqZW_cardIdentity{text-overflow:ellipsis;white-space:nowrap;overflow:hidden}._8WGqZW_cardTitle{flex:1;min-width:0;font-size:14px;font-weight:600;line-height:20px}._8WGqZW_cardIdentity,._8WGqZW_entryValue{font-family:var(--ds-font-family-code);font-size:12px;line-height:18px}._8WGqZW_cardIdentity{width:100%;color:var(--dsw-alias-label-tertiary);display:block}._8WGqZW_cardTrailing{color:var(--dsw-alias-label-tertiary);flex:none;align-items:center;gap:7px;display:inline-flex}._8WGqZW_phaseDot{flex:none;display:inline-flex}._8WGqZW_group{flex-direction:column;gap:10px;display:flex}._8WGqZW_groupTitleRow{align-items:center;gap:8px;min-height:32px;display:flex}._8WGqZW_group+._8WGqZW_group{border-top:.5px solid var(--dsw-alias-border-l2);padding-top:14px}._8WGqZW_headerEnd{min-width:0;margin-left:auto}._8WGqZW_headerEnd>*{max-width:100%}._8WGqZW_groupToggle{color:inherit;font:inherit;text-align:left;cursor:pointer;background:0 0;border:0;flex:none;align-items:center;gap:8px;padding:0;display:flex}._8WGqZW_groupToggle:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}._8WGqZW_groupToggle>._8WGqZW_chevron{transform:rotate(-90deg)}._8WGqZW_groupToggle[aria-expanded=true]>._8WGqZW_chevron{transform:none}._8WGqZW_groupTitle{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:400;line-height:22px}._8WGqZW_groupSub{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;flex-wrap:wrap;gap:4px 8px;margin:-6px 0 0 20px;font-size:12px;line-height:18px;display:flex}._8WGqZW_failedCount{color:var(--dsw-alias-state-error-primary)}._8WGqZW_switcher{white-space:nowrap;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);min-width:0;max-width:100%;height:36px;color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;border:none;align-items:center;gap:12px;padding:0 14px;font-size:14px;line-height:22px;display:inline-flex}._8WGqZW_switcher:hover{background:var(--dsw-alias-interactive-bg-hover)}._8WGqZW_switcher:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}._8WGqZW_switcher>._8WGqZW_chevron{flex:none}._8WGqZW_switcherLabel{text-overflow:ellipsis;min-width:0;max-width:240px;overflow:hidden}._8WGqZW_groupBody{flex-direction:column;gap:10px;display:flex}._8WGqZW_brokenNote{border-radius:var(--dsw-radius-lg);background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent);color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere;white-space:pre-line;margin:0;padding:8px 10px;font-size:12.5px;line-height:18px}._8WGqZW_hint{color:var(--dsw-alias-label-tertiary);flex-wrap:wrap;align-items:baseline;gap:4px 8px;margin:0;font-size:12.5px;line-height:18px;display:flex}._8WGqZW_jumpLink{color:var(--dsw-alias-state-business-primary);font:inherit;cursor:pointer;background:0 0;border:0;padding:0;font-size:12.5px}._8WGqZW_enabledIn{flex-wrap:wrap;align-items:baseline;gap:4px 10px;display:flex}._8WGqZW_card[data-failed=true]{border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent)}._8WGqZW_chevron{color:var(--dsw-alias-label-tertiary);flex:none}._8WGqZW_card[data-open=true] ._8WGqZW_chevron{transform:rotate(180deg)}._8WGqZW_cardDetails{border-top:.5px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-module-platform);padding:10px 14px 12px}._8WGqZW_entryValue{overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);display:block}._8WGqZW_details{grid-template-columns:76px minmax(0,1fr);gap:6px 10px;margin:8px 0 0;display:grid}._8WGqZW_details div{display:contents}._8WGqZW_details dt{color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:17px}._8WGqZW_details dd{overflow-wrap:anywhere;min-width:0;color:var(--dsw-alias-label-secondary);margin:0;font-size:12px;line-height:17px}._8WGqZW_visuallyHidden{clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}@media (prefers-reduced-motion:no-preference){._8WGqZW_chevron{transition:transform .14s var(--ds-ease-in-out)}}@media (width<=680px){._8WGqZW_cards{grid-template-columns:minmax(0,1fr)}}";
		const tagId = "@deepseek-ai/dsh-client-ui-settings-plugin-inventory/PluginInventorySettingsTab.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-plugin-inventory";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var PluginInventorySettingsTab_module_css_default = {
			"brokenNote": "_8WGqZW_brokenNote",
			"card": "_8WGqZW_card",
			"cardContent": "_8WGqZW_cardContent",
			"cardDetails": "_8WGqZW_cardDetails",
			"cardIdentity": "_8WGqZW_cardIdentity",
			"cardMainRow": "_8WGqZW_cardMainRow",
			"cardTitle": "_8WGqZW_cardTitle",
			"cardTrailing": "_8WGqZW_cardTrailing",
			"cards": "_8WGqZW_cards",
			"catalog": "_8WGqZW_catalog",
			"catalogHeading": "_8WGqZW_catalogHeading",
			"chevron": "_8WGqZW_chevron",
			"details": "_8WGqZW_details",
			"enabledIn": "_8WGqZW_enabledIn",
			"entryValue": "_8WGqZW_entryValue",
			"failedCount": "_8WGqZW_failedCount",
			"failure": "_8WGqZW_failure",
			"group": "_8WGqZW_group",
			"groupBody": "_8WGqZW_groupBody",
			"groupSub": "_8WGqZW_groupSub",
			"groupTitle": "_8WGqZW_groupTitle",
			"groupTitleRow": "_8WGqZW_groupTitleRow",
			"groupToggle": "_8WGqZW_groupToggle",
			"headerEnd": "_8WGqZW_headerEnd",
			"hint": "_8WGqZW_hint",
			"jumpLink": "_8WGqZW_jumpLink",
			"mcp": "_8WGqZW_mcp",
			"mcpBody": "_8WGqZW_mcpBody",
			"mcpServer": "_8WGqZW_mcpServer",
			"mcpServers": "_8WGqZW_mcpServers",
			"mcpSummary": "_8WGqZW_mcpSummary",
			"phaseDot": "_8WGqZW_phaseDot",
			"search": "_8WGqZW_search",
			"section": "_8WGqZW_section",
			"status": "_8WGqZW_status",
			"statusWithDot": "_8WGqZW_statusWithDot",
			"switcher": "_8WGqZW_switcher",
			"switcherLabel": "_8WGqZW_switcherLabel",
			"visuallyHidden": "_8WGqZW_visuallyHidden"
		};
		//#endregion
		//#region lib/types/client/McpReadiness.js
		const CONNECTION_KEYS = {
			connecting: "mcpConnecting",
			connected: "mcpConnected",
			reconnecting: "mcpReconnecting",
			disconnected: "mcpDisconnected",
			failed: "mcpFailed",
			disposed: "mcpDisposed"
		};
		const CALL_KEYS = {
			running: "mcpCallRunning",
			succeeded: "mcpCallSucceeded",
			error: "mcpCallError",
			timeout: "mcpCallTimeout",
			cancelled: "mcpCallCancelled"
		};
		const ERROR_KEYS = {
			CONNECT_FAILED: "mcpConnectFailed",
			DISCOVERY_FAILED: "mcpDiscoveryFailed",
			REGISTRATION_FAILED: "mcpRegistrationFailed",
			CONNECTION_CLOSED: "mcpConnectionClosed",
			RETRY_EXHAUSTED: "mcpRetryExhausted",
			CLEANUP_UNCONFIRMED: "mcpCleanupUnconfirmed",
			TOOL_ERROR: "mcpToolError",
			INVALID_RESULT: "mcpInvalidResult",
			CALL_FAILED: "mcpCallFailed",
			TIMEOUT: "mcpCallTimeout",
			CANCELLED: "mcpCallCancelled"
		};
		function time(value, t) {
			const date = new Date(value ?? NaN);
			return Number.isNaN(date.getTime()) ? t("mcpUnknown") : date.toISOString();
		}
		/** Read-only observations from one inventory response, never a connection probe. */
		function McpReadiness({ mcp, t, loading, failed, onRefresh }) {
			const [expanded, setExpanded] = (0, react.useState)(false);
			const detailsId = (0, react.useId)();
			const summary = loading ? t("mcpReading") : failed ? t("mcpReadFailed") : mcp === void 0 ? t("mcpUnknown") : t("mcpCount", { count: mcp.servers.length });
			return (0, react_jsx_runtime.jsxs)("section", {
				className: PluginInventorySettingsTab_module_css_default.mcp,
				"aria-label": t("mcpTitle"),
				children: [(0, react_jsx_runtime.jsxs)("div", {
					className: PluginInventorySettingsTab_module_css_default.groupTitleRow,
					children: [(0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: PluginInventorySettingsTab_module_css_default.groupToggle,
						"aria-label": t("mcpTitle"),
						"aria-expanded": expanded,
						"aria-controls": detailsId,
						onClick: () => {
							setExpanded(!expanded);
						},
						children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {
							className: PluginInventorySettingsTab_module_css_default.chevron,
							size: 12,
							"aria-hidden": "true"
						}), (0, react_jsx_runtime.jsx)("span", {
							className: PluginInventorySettingsTab_module_css_default.groupTitle,
							children: t("mcpTitle")
						})]
					}), (0, react_jsx_runtime.jsx)("span", {
						className: PluginInventorySettingsTab_module_css_default.mcpSummary,
						role: "status",
						children: summary
					})]
				}), (0, react_jsx_runtime.jsx)("div", {
					id: detailsId,
					hidden: !expanded,
					className: PluginInventorySettingsTab_module_css_default.mcpBody,
					children: expanded ? (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [(0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: PluginInventorySettingsTab_module_css_default.jumpLink,
						disabled: loading,
						onClick: onRefresh,
						children: t("mcpRefresh")
					}), loading ? null : failed || mcp === void 0 ? (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("mcpUnavailable")
					}) : (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						(0, react_jsx_runtime.jsxs)("dl", {
							className: PluginInventorySettingsTab_module_css_default.details,
							children: [
								(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpSupport") }), (0, react_jsx_runtime.jsx)("dd", { children: t("mcpSupported") })] }),
								(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpConfigured") }), (0, react_jsx_runtime.jsx)("dd", { children: mcp.servers.length })] }),
								(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpObservedAt") }), (0, react_jsx_runtime.jsx)("dd", { children: time(mcp.observedAt, t) })] })
							]
						}),
						(0, react_jsx_runtime.jsx)("p", {
							className: PluginInventorySettingsTab_module_css_default.hint,
							children: t("mcpScope")
						}),
						(0, react_jsx_runtime.jsx)("p", {
							className: PluginInventorySettingsTab_module_css_default.hint,
							children: t("mcpSnapshotHint")
						}),
						mcp.servers.length === 0 ? (0, react_jsx_runtime.jsx)("p", {
							role: "status",
							children: t("mcpEmpty")
						}) : (0, react_jsx_runtime.jsx)("ul", {
							className: PluginInventorySettingsTab_module_css_default.mcpServers,
							children: mcp.servers.map((server) => {
								const status = server.status;
								const call = status?.lastCall;
								const currentCall = status?.state === "connected" && call?.generation === status.generation;
								const error = status?.lastErrorCode;
								return (0, react_jsx_runtime.jsxs)("li", {
									className: PluginInventorySettingsTab_module_css_default.mcpServer,
									children: [
										(0, react_jsx_runtime.jsx)("strong", { children: server.serverName ?? t("mcpUnknownServer") }),
										(0, react_jsx_runtime.jsx)("code", {
											className: PluginInventorySettingsTab_module_css_default.entryValue,
											children: server.entryId
										}),
										(0, react_jsx_runtime.jsxs)("dl", {
											className: PluginInventorySettingsTab_module_css_default.details,
											children: [
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("configuration") }), (0, react_jsx_runtime.jsx)("dd", { children: t(server.enabled ? "enabledTag" : "disabledTag") })] }),
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpTransport") }), (0, react_jsx_runtime.jsx)("dd", { children: server.transport ?? t("mcpUnknown") })] }),
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpConnection") }), (0, react_jsx_runtime.jsx)("dd", { children: status === null ? t("mcpUnknown") : t(CONNECTION_KEYS[status.state]) })] }),
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpTools") }), (0, react_jsx_runtime.jsx)("dd", { children: status?.state === "connected" ? status.toolCount ?? t("mcpUnknown") : t("mcpUnknown") })] }),
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpResources") }), (0, react_jsx_runtime.jsx)("dd", { children: status?.state !== "connected" || status.resourcesSupported === null ? t("mcpUnknown") : t(status.resourcesSupported ? "mcpYes" : "mcpNo") })] }),
												error == null ? null : (0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpError") }), (0, react_jsx_runtime.jsx)("dd", { children: t(ERROR_KEYS[error]) })] }),
												(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpCall") }), (0, react_jsx_runtime.jsx)("dd", { children: call == null ? t("mcpNotVerified") : t(currentCall ? "mcpCurrentCall" : "mcpHistoricalCall") })] }),
												call == null ? null : (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
													(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpCallOutcome") }), (0, react_jsx_runtime.jsx)("dd", { children: t(CALL_KEYS[call.outcome]) })] }),
													(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpCallStarted") }), (0, react_jsx_runtime.jsx)("dd", { children: time(call.startedAt, t) })] }),
													(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpCallCompleted") }), (0, react_jsx_runtime.jsx)("dd", { children: call.completedAt === null ? t("mcpNoCompletion") : time(call.completedAt, t) })] }),
													call.errorCode === null ? null : (0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: t("mcpCallErrorLabel") }), (0, react_jsx_runtime.jsx)("dd", { children: t(ERROR_KEYS[call.errorCode]) })] })
												] })
											]
										})
									]
								}, server.entryId);
							})
						})
					] })] }) : null
				})]
			});
		}
		//#endregion
		//#region lib/types/client/PluginInventorySettingsTab.js
		const PHASE_KEYS = {
			pending: "pending",
			loading: "loadingPhase",
			active: "active",
			failed: "failed",
			unloading: "unloading"
		};
		/** Localized accessible label for one root Fiber phase. */
		function phaseLabel(phase, t) {
			return phase === null ? t("unobserved") : t(PHASE_KEYS[phase]);
		}
		/** Compact technical names for Settings without changing their module identity. */
		function moduleShortName(moduleName) {
			return (moduleName.startsWith("@") ? moduleName.slice(moduleName.indexOf("/") + 1) : moduleName).replace(/^cordis:/, "").replace(/^cordis-plugin-/, "").replace(/^dsh-(?:host-|client-)?/, "");
		}
		/** Display an entry identity without the composition-only `include:` marker. */
		function entrySubtitle(entryId) {
			return entryId.replace(/^include:/, "");
		}
		/** Preserve translated titles and shorten literal package or module name fallbacks in Settings. */
		function pluginText(row, resolveText) {
			const title = row.meta?.title;
			return {
				title: typeof title === "object" ? resolveText(title) : moduleShortName(title ?? row.moduleName),
				description: row.meta?.description === void 0 ? void 0 : resolveText(row.meta.description) || void 0
			};
		}
		/** Match translated text alongside the row's technical module and entry identities. */
		function matches(row, normalizedQuery, resolveText) {
			if (normalizedQuery.length === 0) return true;
			const { title, description } = pluginText(row, resolveText);
			return [
				row.moduleName,
				row.entryId,
				title,
				description
			].some((value) => value?.toLocaleLowerCase().includes(normalizedQuery));
		}
		/** The roster row shown when the preset switcher has no explicit choice. */
		function fallbackPreset(presets) {
			return presets.find((preset) => preset.isDefault) ?? presets[0];
		}
		/** The switcher's display label for one preset. */
		function presetLabel(preset, t, presetName) {
			const name = presetName(preset);
			if (preset.broken !== void 0) return t("presetOptionBroken", { name });
			if (preset.isDefault) return t("presetOptionDefault", { name });
			return name;
		}
		/** One expandable plugin card; the caller owns the trailing status content. */
		function PluginCard({ rowKey, moduleName, title, description, metadataError, entryId, trailing, ariaLabel, failed, expanded, onToggle, children }) {
			const open = expanded === rowKey;
			const detailId = `plugin-details-${encodeURIComponent(rowKey)}`;
			const descriptionId = (0, react.useId)();
			return (0, react_jsx_runtime.jsxs)("li", {
				className: PluginInventorySettingsTab_module_css_default.card,
				"data-plugin-entry": entryId ?? void 0,
				"data-plugin-module": moduleName,
				"data-failed": failed ? "true" : void 0,
				"data-open": open ? "true" : void 0,
				children: [
					(0, react_jsx_runtime.jsxs)("button", {
						className: PluginInventorySettingsTab_module_css_default.cardContent,
						type: "button",
						"aria-expanded": open,
						"aria-controls": detailId,
						"aria-label": ariaLabel,
						"aria-describedby": description === void 0 ? void 0 : descriptionId,
						onClick: () => {
							onToggle(rowKey);
						},
						children: [
							(0, react_jsx_runtime.jsxs)("span", {
								className: PluginInventorySettingsTab_module_css_default.cardMainRow,
								children: [(0, react_jsx_runtime.jsx)("strong", {
									className: PluginInventorySettingsTab_module_css_default.cardTitle,
									title: moduleName,
									children: title
								}), (0, react_jsx_runtime.jsxs)("span", {
									className: PluginInventorySettingsTab_module_css_default.cardTrailing,
									children: [trailing, (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {
										className: PluginInventorySettingsTab_module_css_default.chevron,
										size: 12,
										"aria-hidden": "true"
									})]
								})]
							}),
							description === void 0 ? null : (0, react_jsx_runtime.jsx)("span", {
								className: PluginInventorySettingsTab_module_css_default.hint,
								id: descriptionId,
								children: description
							}),
							entryId === null ? null : (0, react_jsx_runtime.jsx)("code", {
								className: PluginInventorySettingsTab_module_css_default.cardIdentity,
								title: entryId,
								children: entrySubtitle(entryId)
							})
						]
					}),
					metadataError === void 0 ? null : (0, react_jsx_runtime.jsx)("p", {
						className: PluginInventorySettingsTab_module_css_default.brokenNote,
						role: "status",
						"data-package-meta-error": true,
						children: metadataError
					}),
					open ? (0, react_jsx_runtime.jsx)("div", {
						className: PluginInventorySettingsTab_module_css_default.cardDetails,
						id: detailId,
						children
					}) : null
				]
			});
		}
		/** Detail rows shared by every card: the Loader identity, then labeled facts. */
		function CardFacts({ moduleName, moduleLabel, entryId, facts }) {
			return (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [entryId === null ? null : (0, react_jsx_runtime.jsx)("code", {
				className: PluginInventorySettingsTab_module_css_default.entryValue,
				"data-loader-entry": true,
				children: entryId
			}), (0, react_jsx_runtime.jsxs)("dl", {
				className: PluginInventorySettingsTab_module_css_default.details,
				children: [(0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: moduleLabel }), (0, react_jsx_runtime.jsx)("dd", { children: moduleName })] }), facts.map(([label, value]) => (0, react_jsx_runtime.jsxs)("div", { children: [(0, react_jsx_runtime.jsx)("dt", { children: label }), (0, react_jsx_runtime.jsx)("dd", { children: value })] }, label))]
			})] });
		}
		const PHASE_DOT_STATES = {
			pending: "idle",
			loading: "ongoing",
			unloading: "ongoing"
		};
		/** Whether a live root-fiber phase carries a dot of its own. */
		function showsPhaseDot(phase) {
			return phase === "pending" || phase === "loading" || phase === "unloading";
		}
		/** Status dot naming a live root-fiber phase; rows without a dotted phase show none. */
		function PhaseDot({ phase, t }) {
			const status = phaseLabel(phase, t);
			return (0, react_jsx_runtime.jsx)("span", {
				className: PluginInventorySettingsTab_module_css_default.phaseDot,
				role: "img",
				"aria-label": status,
				title: status,
				children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: PHASE_DOT_STATES[phase] })
			});
		}
		const TAG_TONES = {
			enabled: "success",
			disabled: "neutral",
			conditional: "warning",
			preset: "info",
			failed: "danger"
		};
		/** Enablement tag; `kind` selects the palette. */
		function StateTag({ kind, label }) {
			return (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tag, {
				tone: TAG_TONES[kind],
				children: label
			});
		}
		/** Render the read-only plugin inventory: agent presets first, then the global plane. */
		function PluginInventorySettingsTab({ list, presetName, resolveText, t, useClientSync, retryClient }) {
			const clientSync = useClientSync((snapshot) => snapshot);
			const sectionId = (0, react.useId)();
			const [request, setRequest] = (0, react.useState)(0);
			const [query, setQuery] = (0, react.useState)("");
			const [expanded, setExpanded] = (0, react.useState)(null);
			const [chosenPreset, setChosenPreset] = (0, react.useState)(null);
			const [switcherOpen, setSwitcherOpen] = (0, react.useState)(false);
			const [presetOpen, setPresetOpen] = (0, react.useState)(null);
			const [globalOpen, setGlobalOpen] = (0, react.useState)(null);
			const [state, setState] = (0, react.useState)({ status: "loading" });
			(0, react.useEffect)(() => {
				let current = true;
				Promise.resolve().then(() => list()).then((snapshot) => {
					if (current) setState({
						status: "ready",
						snapshot
					});
				}, () => {
					if (current) setState({ status: "error" });
				});
				return () => {
					current = false;
				};
			}, [list, request]);
			const normalizedQuery = query.trim().toLocaleLowerCase();
			const searching = normalizedQuery.length > 0;
			const snapshot = state.status === "ready" ? state.snapshot : void 0;
			const presets = snapshot?.agentPresets ?? [];
			const selected = presets.find((preset) => preset.id === chosenPreset) ?? fallbackPreset(presets);
			/** Presets that actually enable a module, keyed by module name. */
			const enabledIn = (0, react.useMemo)(() => {
				const found = /* @__PURE__ */ new Map();
				for (const preset of presets) for (const row of preset.rows) {
					if (row.enabled !== true) continue;
					const groups = found.get(row.moduleName);
					if (groups === void 0) found.set(row.moduleName, [preset]);
					else if (!groups.includes(preset)) groups.push(preset);
				}
				return found;
			}, [presets]);
			const entries = snapshot?.entries ?? [];
			const failedEntries = [];
			const regularEntries = [];
			for (const entry of entries) if (entry.fiberPhase === "failed") failedEntries.push(entry);
			else regularEntries.push(entry);
			const entryMatch = (entry) => matches(entry, normalizedQuery, resolveText);
			const rowMatch = (row) => matches(row, normalizedQuery, resolveText);
			const filteredFailed = failedEntries.filter(entryMatch);
			const filteredRegular = regularEntries.filter(entryMatch);
			const globalCount = filteredFailed.length + filteredRegular.length;
			const selectedRows = selected === void 0 ? [] : selected.rows.filter(rowMatch);
			const otherPresetMatches = searching ? presets.filter((preset) => preset !== selected && preset.rows.some(rowMatch)) : [];
			const otherMatchCount = otherPresetMatches.reduce((total, preset) => total + preset.rows.filter(rowMatch).length, 0);
			const presetEffectiveOpen = searching || (presetOpen ?? false);
			const globalEffectiveOpen = searching || (globalOpen ?? false);
			const nothingMatches = searching && globalCount === 0 && selectedRows.length === 0 && otherPresetMatches.length === 0;
			const retry = () => {
				setState({ status: "loading" });
				setRequest((value) => value + 1);
			};
			const toggleRow = (key) => {
				setExpanded((current) => current === key ? null : key);
			};
			/** Trailing status and detail facts for one row of the selected preset. */
			const presetRowCard = (preset, row, index) => {
				const key = `preset:${preset.id}:${String(index)}`;
				const { title, description } = pluginText(row, resolveText);
				const failed = row.fiberPhase === "failed";
				const stateText = failed ? t("failedTag") : row.enabled === true ? t("enabledTag") : row.enabled === false ? t("disabledTag") : t("conditionalTag");
				const kind = failed ? "failed" : row.enabled === true ? "enabled" : row.enabled === false ? "disabled" : "conditional";
				return (0, react_jsx_runtime.jsx)(PluginCard, {
					rowKey: key,
					moduleName: row.moduleName,
					title,
					description,
					metadataError: row.meta?.error === void 0 ? void 0 : t("metadataError", { error: row.meta.error }),
					entryId: row.entryId,
					failed,
					expanded,
					onToggle: toggleRow,
					ariaLabel: `${title}${row.entryId === null ? "" : `, ${row.entryId}`}, ${stateText}`,
					trailing: (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [row.enabled === true && showsPhaseDot(row.fiberPhase) ? (0, react_jsx_runtime.jsx)(PhaseDot, {
						phase: row.fiberPhase,
						t
					}) : null, (0, react_jsx_runtime.jsx)(StateTag, {
						kind,
						label: stateText
					})] }),
					children: (0, react_jsx_runtime.jsx)(CardFacts, {
						moduleName: row.moduleName,
						moduleLabel: t("moduleLabel"),
						entryId: row.entryId,
						facts: [
							[t("fromPreset"), presetName(preset)],
							[t("configuration"), stateText],
							...row.fiberPhase === null ? [] : [[t("runtime"), phaseLabel(row.fiberPhase, t)]],
							...row.condition === void 0 ? [] : [[t("condition"), (0, react_jsx_runtime.jsx)("code", { children: row.condition }, "condition")]]
						]
					})
				}, key);
			};
			/** One global-plane row; a preset-provided row carries the presets that enable it. */
			const globalRowCard = (entry, providers) => {
				const key = `global:${entry.entryId}`;
				const { title, description } = pluginText(entry, resolveText);
				const failed = entry.fiberPhase === "failed";
				const stateText = failed ? t("failedTag") : providers !== void 0 ? t("presetEnabledTag") : t(entry.enabled ? "enabledTag" : "disabledTag");
				const kind = failed ? "failed" : providers !== void 0 ? "preset" : entry.enabled ? "enabled" : "disabled";
				return (0, react_jsx_runtime.jsx)(PluginCard, {
					rowKey: key,
					moduleName: entry.moduleName,
					title,
					description,
					metadataError: entry.meta?.error === void 0 ? void 0 : t("metadataError", { error: entry.meta.error }),
					entryId: entry.entryId,
					failed,
					expanded,
					onToggle: toggleRow,
					ariaLabel: `${title}, ${entry.entryId}, ${stateText}`,
					trailing: (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [entry.enabled && showsPhaseDot(entry.fiberPhase) ? (0, react_jsx_runtime.jsx)(PhaseDot, {
						phase: entry.fiberPhase,
						t
					}) : null, (0, react_jsx_runtime.jsx)(StateTag, {
						kind,
						label: stateText
					})] }),
					children: (0, react_jsx_runtime.jsx)(CardFacts, {
						moduleName: entry.moduleName,
						moduleLabel: t("moduleLabel"),
						entryId: entry.entryId,
						facts: providers !== void 0 ? [[t("configuration"), t("presetProvidedDetail")], [t("enabledIn"), (0, react_jsx_runtime.jsxs)("span", {
							className: PluginInventorySettingsTab_module_css_default.enabledIn,
							children: [(0, react_jsx_runtime.jsx)("span", { children: providers.map((preset) => presetName(preset)).join(" · ") }), (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: PluginInventorySettingsTab_module_css_default.jumpLink,
								onClick: () => {
									setChosenPreset(providers[0].id);
								},
								children: t("viewInPreset")
							})]
						})]] : [[t("configuration"), t(entry.enabled ? "enabledTag" : "disabledTag")], ...entry.enabled ? [[t("runtime"), phaseLabel(entry.fiberPhase, t)]] : []]
					})
				}, key);
			};
			return (0, react_jsx_runtime.jsxs)("div", {
				className: PluginInventorySettingsTab_module_css_default.section,
				"aria-busy": state.status === "loading",
				children: [
					clientSync.syncing ? (0, react_jsx_runtime.jsxs)("p", {
						className: `${PluginInventorySettingsTab_module_css_default.status} ${PluginInventorySettingsTab_module_css_default.statusWithDot}`,
						role: "status",
						children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: "ongoing" }), t("clientSyncing")]
					}) : null,
					clientSync.failures.length === 0 ? null : (0, react_jsx_runtime.jsxs)("div", {
						className: PluginInventorySettingsTab_module_css_default.failure,
						"data-client-sync-failure": true,
						children: [
							(0, react_jsx_runtime.jsxs)("p", {
								className: PluginInventorySettingsTab_module_css_default.statusWithDot,
								role: "alert",
								children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: "error" }), t("clientSyncFailed")]
							}),
							(0, react_jsx_runtime.jsx)("ul", { children: clientSync.failures.map((failure) => (0, react_jsx_runtime.jsxs)("li", { children: [
								failure.id,
								": ",
								failure.message
							] }, failure.id)) }),
							(0, react_jsx_runtime.jsx)("button", {
								type: "button",
								disabled: clientSync.syncing,
								onClick: retryClient,
								children: t("clientSyncRetry")
							})
						]
					}),
					state.status === "loading" ? (0, react_jsx_runtime.jsxs)("p", {
						className: `${PluginInventorySettingsTab_module_css_default.status} ${PluginInventorySettingsTab_module_css_default.statusWithDot}`,
						role: "status",
						children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: "ongoing" }), t("loading")]
					}) : null,
					state.status === "error" ? (0, react_jsx_runtime.jsxs)("div", {
						className: PluginInventorySettingsTab_module_css_default.failure,
						children: [(0, react_jsx_runtime.jsxs)("p", {
							className: PluginInventorySettingsTab_module_css_default.statusWithDot,
							role: "alert",
							children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, { state: "error" }), t("error")]
						}), (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							onClick: retry,
							children: t("retry")
						})]
					}) : null,
					snapshot !== void 0 ? (0, react_jsx_runtime.jsxs)("div", {
						className: PluginInventorySettingsTab_module_css_default.catalog,
						children: [
							(0, react_jsx_runtime.jsxs)("label", {
								className: PluginInventorySettingsTab_module_css_default.search,
								children: [
									(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconSearchOutlineRegular, { "aria-hidden": "true" }),
									(0, react_jsx_runtime.jsx)("span", {
										className: PluginInventorySettingsTab_module_css_default.visuallyHidden,
										children: t("search")
									}),
									(0, react_jsx_runtime.jsx)("input", {
										type: "search",
										value: query,
										placeholder: t("search"),
										"aria-label": t("search"),
										onChange: (event) => {
											setQuery(event.currentTarget.value);
										}
									})
								]
							}),
							entries.length === 0 && presets.length === 0 ? (0, react_jsx_runtime.jsx)("p", {
								className: PluginInventorySettingsTab_module_css_default.status,
								children: t("empty")
							}) : null,
							nothingMatches ? (0, react_jsx_runtime.jsx)("p", {
								className: PluginInventorySettingsTab_module_css_default.status,
								children: t("emptySearch")
							}) : null,
							selected !== void 0 ? (0, react_jsx_runtime.jsxs)("section", {
								className: PluginInventorySettingsTab_module_css_default.group,
								"data-plugin-scope": "preset",
								"data-preset-id": selected.id,
								children: [
									(0, react_jsx_runtime.jsxs)("div", {
										className: PluginInventorySettingsTab_module_css_default.groupTitleRow,
										children: [(0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: PluginInventorySettingsTab_module_css_default.groupToggle,
											"aria-expanded": presetEffectiveOpen,
											"aria-controls": `${sectionId}-preset`,
											onClick: () => {
												setPresetOpen(!presetEffectiveOpen);
											},
											children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {
												className: PluginInventorySettingsTab_module_css_default.chevron,
												size: 12,
												"aria-hidden": "true"
											}), (0, react_jsx_runtime.jsx)("span", {
												className: PluginInventorySettingsTab_module_css_default.groupTitle,
												children: t("presetTitle")
											})]
										}), (0, react_jsx_runtime.jsx)("div", {
											className: PluginInventorySettingsTab_module_css_default.headerEnd,
											children: (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Menu, {
												open: switcherOpen,
												onClose: () => {
													setSwitcherOpen(false);
												},
												items: presets.map((preset) => ({
													id: preset.id,
													label: presetLabel(preset, t, presetName)
												})),
												selectedId: selected.id,
												onSelect: (id) => {
													setSwitcherOpen(false);
													setChosenPreset(id);
												},
												align: "end",
												portal: true,
												anchor: (0, react_jsx_runtime.jsxs)("button", {
													type: "button",
													className: PluginInventorySettingsTab_module_css_default.switcher,
													"aria-haspopup": "menu",
													"aria-expanded": switcherOpen,
													"aria-label": t("switcherLabel"),
													onClick: () => {
														setSwitcherOpen((value) => !value);
													},
													children: [(0, react_jsx_runtime.jsx)("span", {
														className: PluginInventorySettingsTab_module_css_default.switcherLabel,
														children: presetLabel(selected, t, presetName)
													}), (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {
														className: PluginInventorySettingsTab_module_css_default.chevron,
														"aria-hidden": "true"
													})]
												})
											})
										})]
									}),
									(0, react_jsx_runtime.jsxs)("p", {
										className: PluginInventorySettingsTab_module_css_default.groupSub,
										children: [t("presetSubtitle"), (0, react_jsx_runtime.jsx)("span", {
											"data-preset-plugin-count": selectedRows.length,
											children: ` · ${String(selectedRows.length)} ${t("countUnit")}`
										})]
									}),
									presetEffectiveOpen ? (0, react_jsx_runtime.jsxs)("div", {
										id: `${sectionId}-preset`,
										className: PluginInventorySettingsTab_module_css_default.groupBody,
										children: [
											selected.broken !== void 0 ? (0, react_jsx_runtime.jsx)("p", {
												className: PluginInventorySettingsTab_module_css_default.brokenNote,
												role: "alert",
												children: selected.broken
											}) : null,
											selectedRows.length > 0 ? (0, react_jsx_runtime.jsx)("ul", {
												className: PluginInventorySettingsTab_module_css_default.cards,
												children: selectedRows.map((row, index) => presetRowCard(selected, row, index))
											}) : null,
											otherMatchCount > 0 ? (0, react_jsx_runtime.jsxs)("p", {
												className: PluginInventorySettingsTab_module_css_default.hint,
												children: [t("matchesInOtherPresets", { count: String(otherMatchCount) }), otherPresetMatches.map((preset) => (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: PluginInventorySettingsTab_module_css_default.jumpLink,
													onClick: () => {
														setChosenPreset(preset.id);
													},
													children: presetName(preset)
												}, preset.id))]
											}) : null
										]
									}) : null
								]
							}) : null,
							entries.length > 0 ? (0, react_jsx_runtime.jsxs)("section", {
								className: PluginInventorySettingsTab_module_css_default.group,
								"data-plugin-scope": "global",
								children: [
									(0, react_jsx_runtime.jsx)("div", {
										className: PluginInventorySettingsTab_module_css_default.groupTitleRow,
										children: (0, react_jsx_runtime.jsxs)("button", {
											type: "button",
											className: PluginInventorySettingsTab_module_css_default.groupToggle,
											"aria-expanded": globalEffectiveOpen,
											"aria-controls": `${sectionId}-global`,
											onClick: () => {
												setGlobalOpen(!globalEffectiveOpen);
											},
											children: [(0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {
												className: PluginInventorySettingsTab_module_css_default.chevron,
												size: 12,
												"aria-hidden": "true"
											}), (0, react_jsx_runtime.jsx)("span", {
												className: PluginInventorySettingsTab_module_css_default.groupTitle,
												children: t("globalTitle")
											})]
										})
									}),
									(0, react_jsx_runtime.jsxs)("p", {
										className: PluginInventorySettingsTab_module_css_default.groupSub,
										children: [
											t("globalSubtitle"),
											(0, react_jsx_runtime.jsx)("span", {
												"data-plugin-count": globalCount,
												children: ` · ${String(globalCount)} ${t("countUnit")}`
											}),
											filteredFailed.length > 0 ? (0, react_jsx_runtime.jsxs)("span", {
												className: PluginInventorySettingsTab_module_css_default.failedCount,
												children: [
													filteredFailed.length,
													" ",
													t("failedCountLabel")
												]
											}) : null
										]
									}),
									globalEffectiveOpen && globalCount > 0 ? (0, react_jsx_runtime.jsxs)("ul", {
										className: PluginInventorySettingsTab_module_css_default.cards,
										id: `${sectionId}-global`,
										children: [filteredFailed.map((entry) => globalRowCard(entry)), filteredRegular.map((entry) => globalRowCard(entry, entry.enabled ? void 0 : enabledIn.get(entry.moduleName)))]
									}) : null
								]
							}) : null
						]
					}) : null,
					(0, react_jsx_runtime.jsx)(McpReadiness, {
						mcp: snapshot?.mcp,
						t,
						loading: state.status === "loading",
						failed: state.status === "error",
						onRefresh: retry
					})
				]
			});
		}
		//#endregion
		//#region lib/types/client/locales.js
		/** Copy dictionaries for the plugin inventory Settings section. */
		/** Simplified Chinese dictionary and key source of truth. */
		const zh = {
			mcpTitle: "MCP 服务",
			mcpRefresh: "刷新插件与 MCP 状态",
			mcpReading: "读取中",
			mcpReadFailed: "读取失败",
			mcpCount: "已配置 {count} 项",
			mcpSupport: "状态支持",
			mcpSupported: "支持 MCP 状态查看",
			mcpConfigured: "已配置服务",
			mcpObservedAt: "读取时间（UTC）",
			mcpScope: "仅统计当前 Host 已载入的配置项，包含已停用项；未实例化的角色配置不在此范围。",
			mcpSnapshotHint: "以下是读取时的观察结果，不保证持续连通。工具数为 0 的资源型服务也可正常连接；调用记录不会触发重试。",
			mcpUnavailable: "MCP 状态未知，暂时无法确认已配置服务数。",
			mcpEmpty: "当前范围内已配置 0 个 MCP 服务，这是正常空态。",
			mcpUnknown: "未知",
			mcpUnknownServer: "名称未知的服务",
			mcpTransport: "传输方式",
			mcpConnection: "连接观察",
			mcpTools: "本次发现工具",
			mcpResources: "资源能力",
			mcpYes: "支持",
			mcpNo: "不支持",
			mcpConnecting: "连接中",
			mcpConnected: "已连接（观察时）",
			mcpReconnecting: "重连中",
			mcpDisconnected: "已断开",
			mcpFailed: "连接失败",
			mcpDisposed: "已释放",
			mcpError: "连接错误",
			mcpCall: "实际工具调用",
			mcpNotVerified: "未验收，无实际调用记录",
			mcpCurrentCall: "本次连接的调用记录（观察时）",
			mcpHistoricalCall: "历史调用记录，不代表当前可用",
			mcpCallOutcome: "调用结果",
			mcpCallStarted: "开始时间（UTC）",
			mcpCallCompleted: "完成时间（UTC）",
			mcpNoCompletion: "未记录完成",
			mcpCallErrorLabel: "调用错误",
			mcpCallRunning: "调用中，尚未验收",
			mcpCallSucceeded: "调用成功",
			mcpCallError: "调用错误",
			mcpCallTimeout: "调用超时，结果未确认",
			mcpCallCancelled: "调用取消，结果未确认",
			mcpConnectFailed: "连接建立失败",
			mcpDiscoveryFailed: "能力发现失败",
			mcpRegistrationFailed: "工具注册失败",
			mcpConnectionClosed: "连接已关闭",
			mcpRetryExhausted: "连接重试已用尽",
			mcpCleanupUnconfirmed: "连接清理未确认",
			mcpToolError: "服务返回工具错误",
			mcpInvalidResult: "工具结果无效",
			mcpCallFailed: "调用失败",
			tab: "插件列表",
			loading: "正在读取插件…",
			clientSyncing: "正在同步本页面的插件…",
			clientSyncFailed: "本页面的插件未能完成同步；服务端的启用状态保持不变。",
			clientSyncRetry: "重试本页面同步",
			error: "暂时无法读取插件。",
			metadataError: "包元信息错误：{error}",
			retry: "重试",
			search: "搜索插件",
			empty: "暂无插件。",
			emptySearch: "没有匹配的插件。",
			presetTitle: "会话插件",
			presetSubtitle: "由 Agent 预设按会话组成",
			countUnit: "个",
			switcherLabel: "选择要查看的 Agent 预设",
			presetOptionDefault: "{name}（默认）",
			presetOptionBroken: "{name}（加载失败）",
			globalTitle: "全局插件",
			globalSubtitle: "系统与所有会话共用",
			presetProvidedDetail: "全局已停用，由 Agent 预设按会话提供",
			enabledIn: "启用于",
			viewInPreset: "去预设分组查看",
			matchesInOtherPresets: "其他预设中还有 {count} 个匹配：",
			failedCountLabel: "个失败",
			enabledTag: "已启用",
			disabledTag: "已停用",
			conditionalTag: "条件启用",
			presetEnabledTag: "预设中启用",
			failedTag: "启动失败",
			moduleLabel: "完整名称",
			fromPreset: "来自",
			condition: "禁用条件",
			configuration: "配置状态",
			runtime: "运行状态",
			unobserved: "未运行",
			pending: "等待依赖",
			loadingPhase: "加载中",
			active: "运行中",
			failed: "启动失败",
			unloading: "卸载中"
		};
		/** English dictionary checked against the Chinese key set. */
		const en = {
			mcpTitle: "MCP services",
			mcpRefresh: "Refresh plugin and MCP status",
			mcpReading: "Reading",
			mcpReadFailed: "Read failed",
			mcpCount: "{count} configured",
			mcpSupport: "Status support",
			mcpSupported: "MCP observations supported",
			mcpConfigured: "Configured services",
			mcpObservedAt: "Read at (UTC)",
			mcpScope: "Current Host Loader configuration entries, including disabled entries. Uninstantiated role configurations are outside this scope.",
			mcpSnapshotHint: "Observations reflect this read, not continuous reachability. A resources-only service can connect with zero tools. Call records never trigger a retry.",
			mcpUnavailable: "MCP status is unknown; the configured service count cannot be confirmed.",
			mcpEmpty: "There are 0 configured MCP services in this scope. This is a normal empty state.",
			mcpUnknown: "Unknown",
			mcpUnknownServer: "Service with unknown name",
			mcpTransport: "Transport",
			mcpConnection: "Connection observation",
			mcpTools: "Discovered tools",
			mcpResources: "Resource capability",
			mcpYes: "Supported",
			mcpNo: "Not supported",
			mcpConnecting: "Connecting",
			mcpConnected: "Connected at observation",
			mcpReconnecting: "Reconnecting",
			mcpDisconnected: "Disconnected",
			mcpFailed: "Connection failed",
			mcpDisposed: "Disposed",
			mcpError: "Connection error",
			mcpCall: "Actual tool call",
			mcpNotVerified: "Not verified; no actual call recorded",
			mcpCurrentCall: "Call from this connection at observation",
			mcpHistoricalCall: "Historical call; does not establish current availability",
			mcpCallOutcome: "Call outcome",
			mcpCallStarted: "Started at (UTC)",
			mcpCallCompleted: "Completed at (UTC)",
			mcpNoCompletion: "Completion not recorded",
			mcpCallErrorLabel: "Call error",
			mcpCallRunning: "Running; not yet verified",
			mcpCallSucceeded: "Call succeeded",
			mcpCallError: "Call error",
			mcpCallTimeout: "Call timed out; outcome unconfirmed",
			mcpCallCancelled: "Call cancelled; outcome unconfirmed",
			mcpConnectFailed: "Connection could not be established",
			mcpDiscoveryFailed: "Capability discovery failed",
			mcpRegistrationFailed: "Tool registration failed",
			mcpConnectionClosed: "Connection closed",
			mcpRetryExhausted: "Connection retries exhausted",
			mcpCleanupUnconfirmed: "Connection cleanup unconfirmed",
			mcpToolError: "Server returned a tool error",
			mcpInvalidResult: "Invalid tool result",
			mcpCallFailed: "Call failed",
			tab: "Plugin list",
			loading: "Reading plugins…",
			clientSyncing: "Syncing plugins on this page…",
			clientSyncFailed: "Some plugins could not sync on this page. Host enablement is unchanged.",
			clientSyncRetry: "Retry this page",
			error: "Plugins are temporarily unavailable.",
			metadataError: "Package metadata error: {error}",
			retry: "Retry",
			search: "Search plugins",
			empty: "No plugins are available.",
			emptySearch: "No matching plugins.",
			presetTitle: "Session plugins",
			presetSubtitle: "Composed per session by agent presets",
			countUnit: "plugins",
			switcherLabel: "Choose the agent preset to inspect",
			presetOptionDefault: "{name} (default)",
			presetOptionBroken: "{name} (failed to load)",
			globalTitle: "Global plugins",
			globalSubtitle: "Shared by the system and every session",
			presetProvidedDetail: "Disabled globally; agent presets provide it per session",
			enabledIn: "Enabled in",
			viewInPreset: "View in the preset group",
			matchesInOtherPresets: "{count} more matches in other presets: ",
			failedCountLabel: "failed",
			enabledTag: "Enabled",
			disabledTag: "Disabled",
			conditionalTag: "Conditional",
			presetEnabledTag: "Enabled via presets",
			failedTag: "Failed",
			moduleLabel: "Module",
			fromPreset: "From",
			condition: "Disabled when",
			configuration: "Configuration",
			runtime: "Status",
			unobserved: "Not running",
			pending: "Waiting for dependencies",
			loadingPhase: "Loading",
			active: "Running",
			failed: "Failed to start",
			unloading: "Unloading"
		};
		//#endregion
		//#region lib/types/client/index.js
		/** Read-only Host plugin inventory registered into Web Settings. */
		/** Dictionary namespace owned by this plugin. */
		const NS = "settings.pluginInventory";
		/** Services required by the Settings registration and generated Remote face. */
		const inject = [
			"slots",
			"locale",
			"remote",
			"remote.pluginInventory",
			"modules"
		];
		/** Contribute the lazy inventory tab to the Plugins settings section. */
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "ui-settings-plugin-inventory: dictionaries");
			const t = ctx.locale.bind(NS);
			const list = async () => {
				const result = await ctx.remote.pluginInventory.list();
				if (!result.ok) throw new Error(`pluginInventory.list failed: ${result.error.code}: ${result.error.message}`);
				return result.value;
			};
			const agentPresetCopy = ctx.locale.bind("settings.agentPreset");
			const presetName = (preset) => presetDisplayText(preset, agentPresetCopy).name;
			const injected = () => ({
				list,
				presetName,
				resolveText: (text) => ctx.locale.resolveText(text),
				hooks: { clientSync: ctx.modules.entries.state },
				retryClient: () => {
					ctx.modules.entries.retry().catch((error) => {
						ctx.logger.error(error);
					});
				}
			});
			ctx.slots.inject("settings.plugins.tab", () => ctx.slots.register({
				name: "settings.plugins.tab",
				id: "all",
				order: 10,
				label: () => t("tab"),
				locale: NS,
				inject: injected
			}, PluginInventorySettingsTab));
		}
		//#endregion
		exports.NS = NS;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map