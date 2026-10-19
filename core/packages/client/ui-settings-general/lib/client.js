window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-client-ui-settings-general",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let _deepseek_ai_dsh_client_ui_slots = require("@deepseek-ai/dsh-client-ui-slots");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let _deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");
		let react = require("react");
		let react_dom = require("react-dom");
		let react_jsx_runtime = require("react/jsx-runtime");
		//#region src/client/shell-store.ts
		/**
		* Declare the settings dialog state and its complete mutation API.
		* @returns one root-scoped store handle for the settings shell.
		*/
		function createSettingsShellStore() {
			return (0, _deepseek_ai_dsh_client_store.defineStore)({
				init: () => ({
					open: false,
					activeId: void 0,
					navigation: void 0
				}),
				actions: {
					open: (d) => {
						d.open = true;
					},
					close: (d) => {
						d.open = false;
						d.activeId = void 0;
						d.navigation = void 0;
					},
					select: (d, id) => {
						d.activeId = id;
						d.navigation = void 0;
					},
					openSection: (d, id, target) => {
						d.activeId = id;
						d.navigation = target;
						d.open = true;
					}
				}
			});
		}
		/** User-facing shell transitions; lifecycle cleanup uses the raw store actions. */
		function createSettingsNavigation(shell, beforeNavigation, hasSection) {
			return {
				requestOpen: () => {
					if (shell.getSnapshot().open) return true;
					if (!beforeNavigation("open")) return false;
					shell.actions.open();
					return true;
				},
				requestClose: () => {
					if (!shell.getSnapshot().open) return true;
					if (!beforeNavigation("close")) return false;
					shell.actions.close();
					return true;
				},
				requestSelect: (id) => {
					if (!hasSection(id)) return false;
					if (shell.getSnapshot().activeId === id) return true;
					if (!beforeNavigation("select")) return false;
					shell.actions.select(id);
					return true;
				},
				requestOpenSection: (id, target) => {
					if (!hasSection(id)) return false;
					if (!beforeNavigation("open-section")) return false;
					shell.actions.openSection(id, target);
					return true;
				}
			};
		}
		//#endregion
		//#region ../../../node_modules/.pnpm/clsx@2.1.1/node_modules/clsx/dist/clsx.mjs
		function r(e) {
			var t, f, n = "";
			if ("string" == typeof e || "number" == typeof e) n += e;
			else if ("object" == typeof e) if (Array.isArray(e)) {
				var o = e.length;
				for (t = 0; t < o; t++) e[t] && (f = r(e[t])) && (n && (n += " "), n += f);
			} else for (f in e) e[f] && (n && (n += " "), n += f);
			return n;
		}
		function clsx() {
			for (var e, t, f = 0, n = "", o = arguments.length; f < o; f++) (e = arguments[f]) && (t = r(e)) && (n && (n += " "), n += t);
			return n;
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/SettingsRoot.module.css.mjs
		const css$7 = ".GkEzmG_triggerRow{flex:none;align-items:center;gap:8px;width:calc(100% + 4px);margin:4px -2px;display:flex;position:relative}.GkEzmG_triggerRow.GkEzmG_railRow{width:36px;margin:8px 0 10px}.GkEzmG_trigger{box-sizing:border-box;border-radius:var(--dsw-radius-md);cursor:pointer;width:auto;min-width:0;height:42px;color:var(--dsw-alias-label-primary);background:0 0;border:none;flex:1;align-items:center;gap:8px;margin:0;padding:0 10px 0 8px;font-family:inherit;font-size:14px;line-height:22px;display:flex;overflow:hidden}.GkEzmG_trigger:hover{background:var(--dsw-alias-interactive-bg-hover)}.GkEzmG_trigger.GkEzmG_rail{flex:none;justify-content:center;gap:0;width:36px;height:36px;margin:0;padding:0}.GkEzmG_triggerLabel{white-space:nowrap;overflow:hidden}.GkEzmG_overlay{z-index:1000;justify-content:center;align-items:center;display:flex;position:fixed;inset:0}.GkEzmG_mask{background:var(--dsw-alias-bg-mask-1);backdrop-filter:var(--dsw-mask-blur);position:absolute;inset:0}.GkEzmG_panel{z-index:1;width:800px;height:min(800px, calc(100vh - 2 * max(24px, var(--dsh-frame-top-clearance,24px))));border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);max-width:calc(100vw - 48px);box-shadow:var(--dsw-elevation-prominent);--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);display:flex;position:relative;overflow:hidden}.GkEzmG_panel:focus{outline:none}.GkEzmG_nav{box-sizing:border-box;flex-direction:column;flex:none;gap:18px;width:188px;padding:22px 12px 0;display:flex}.GkEzmG_navTitle{color:var(--dsw-alias-label-primary);padding:0 12px;font-size:16px;font-weight:500;line-height:24px}.GkEzmG_navList{flex-direction:column;gap:4px;display:flex;overflow-y:auto}.GkEzmG_navCell{box-sizing:border-box;border-radius:var(--dsw-radius-md);cursor:pointer;height:40px;color:var(--dsw-alias-label-primary);text-align:left;background:0 0;border:none;align-items:center;gap:8px;padding:9px 16px 9px 12px;font-family:inherit;font-size:14px;font-weight:400;line-height:22px;display:flex}.GkEzmG_navCell:hover{background:var(--dsw-specific-sidebar-nav-item-hover)}.GkEzmG_navCell.GkEzmG_active{background:var(--dsw-specific-sidebar-nav-item-active)}.GkEzmG_navIcon{flex:none}.GkEzmG_navLabel{white-space:nowrap;text-overflow:ellipsis;flex:1;min-width:0;overflow:hidden}.GkEzmG_content{flex-direction:column;flex:1;min-width:0;display:flex}.GkEzmG_header{box-sizing:border-box;flex:none;justify-content:space-between;align-items:flex-start;gap:8px;height:54px;padding:20px 14px 8px 10px;display:flex}.GkEzmG_actions{justify-content:flex-end;align-items:center;gap:8px;min-width:0;margin-left:auto;display:flex}.GkEzmG_close{border-radius:var(--dsw-radius-sm);cursor:pointer;width:28px;height:28px;color:var(--dsw-alias-label-primary);background:0 0;border:none;justify-content:center;align-items:center;padding:0;display:inline-flex}.GkEzmG_close:hover{background:var(--dsw-alias-interactive-bg-hover)}.GkEzmG_options{flex:1;min-height:0;padding:0 24px 24px;overflow-y:auto}.GkEzmG_hiddenLabel{clip:rect(0 0 0 0);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}";
		const tagId$7 = "@deepseek-ai/dsh-client-ui-settings-general/SettingsRoot.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$7) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$7;
			tag.textContent = css$7;
			document.head.appendChild(tag);
		}
		var SettingsRoot_module_css_default = {
			"actions": "GkEzmG_actions",
			"active": "GkEzmG_active",
			"close": "GkEzmG_close",
			"content": "GkEzmG_content",
			"header": "GkEzmG_header",
			"hiddenLabel": "GkEzmG_hiddenLabel",
			"mask": "GkEzmG_mask",
			"nav": "GkEzmG_nav",
			"navCell": "GkEzmG_navCell",
			"navIcon": "GkEzmG_navIcon",
			"navLabel": "GkEzmG_navLabel",
			"navList": "GkEzmG_navList",
			"navTitle": "GkEzmG_navTitle",
			"options": "GkEzmG_options",
			"overlay": "GkEzmG_overlay",
			"panel": "GkEzmG_panel",
			"rail": "GkEzmG_rail",
			"railRow": "GkEzmG_railRow",
			"trigger": "GkEzmG_trigger",
			"triggerLabel": "GkEzmG_triggerLabel",
			"triggerRow": "GkEzmG_triggerRow"
		};
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/DesktopUpdateIndicator.module.css.mjs
		const css$6 = "._1eiNhq_indicator{box-sizing:border-box;border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color) 20%, transparent);border-radius:var(--dsw-radius-sm);height:28px;color:var(--dsw-alias-brand-primary-new-colorprimary-new-color);background:color-mix(in srgb, var(--dsw-alias-brand-primary-new-colorprimary-new-color) 8%, transparent);text-align:left;white-space:nowrap;cursor:pointer;flex:none;grid-template-columns:14px max-content;align-items:center;column-gap:4px;padding:0 8px;font-family:inherit;font-size:12px;font-weight:500;line-height:18px;display:inline-grid}._1eiNhq_icon{place-items:center;width:14px;height:14px;display:grid}._1eiNhq_badge{inset-inline-end:2px;corner-shape:round;background:var(--dsw-alias-brand-primary-new-colorprimary-new-color);border-radius:50%;width:6px;height:6px;position:absolute;top:2px}._1eiNhq_errorDot{corner-shape:round;background:currentColor;border-radius:50%;width:6px;height:6px}._1eiNhq_spinner{animation:1s linear infinite _1eiNhq_spin}@keyframes _1eiNhq_spin{to{transform:rotate(360deg)}}@media (prefers-reduced-motion:reduce){._1eiNhq_spinner{animation:none}}._1eiNhq_indicator[aria-disabled=true]{cursor:default}";
		const tagId$6 = "@deepseek-ai/dsh-client-ui-settings-general/DesktopUpdateIndicator.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$6) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$6;
			tag.textContent = css$6;
			document.head.appendChild(tag);
		}
		var DesktopUpdateIndicator_module_css_default = {
			"badge": "_1eiNhq_badge",
			"errorDot": "_1eiNhq_errorDot",
			"icon": "_1eiNhq_icon",
			"indicator": "_1eiNhq_indicator",
			"spin": "_1eiNhq_spin",
			"spinner": "_1eiNhq_spinner"
		};
		//#endregion
		//#region src/client/DesktopUpdateIndicator.tsx
		/** Optional Electron status presentation; the native shell owns actions and Web owns visible copy. */
		const BUSY_PHASES = new Set([
			"checking",
			"downloading",
			"verifying",
			"installing"
		]);
		function updateCopy(state, t) {
			const label = {
				idle: "",
				checking: t("desktop.update.checking"),
				available: t("desktop.update.available"),
				downloading: t("desktop.update.progress", { percent: state.percent ?? 0 }),
				verifying: t("desktop.update.verifying"),
				installing: t("desktop.update.installing"),
				ready: t("desktop.update.ready"),
				error: t("desktop.update.retry")
			}[state.phase];
			if (state.phase === "error") return {
				label,
				detail: {
					check: t("desktop.update.checkFailed"),
					"check-network": t("desktop.update.checkNetworkFailed"),
					download: t("desktop.update.downloadFailed"),
					"download-network": t("desktop.update.downloadNetworkFailed"),
					install: t("desktop.update.installFailed"),
					"install-network": t("desktop.update.installNetworkFailed"),
					"stop-failed": t("desktop.update.stopFailed"),
					"tasks-changed": t("desktop.update.tasksChanged"),
					"tasks-unavailable": t("desktop.update.tasksUnavailable")
				}[state.failure ?? "install"]
			};
			if (state.phase === "downloading" && state.version !== void 0) return {
				label,
				detail: t("desktop.update.downloadDetail", {
					percent: state.percent ?? 0,
					version: state.version
				})
			};
			return {
				label,
				detail: state.version === void 0 ? label : t("desktop.update.versionDetail", {
					label,
					version: state.version
				})
			};
		}
		/**
		* Render update status with connection-indicator geometry and brand-blue labels, including retries.
		* @param props - Connection priority, sidebar width, and localized bridge-failure copy.
		* @returns Desktop-only status beside the account button, or nothing in browsers.
		*/
		function DesktopUpdateIndicator({ wide, hidden, t, view, onOpen }) {
			const { presentation: state, failed, opening } = view;
			if (!wide || hidden || !failed && (state === void 0 || state.phase === "idle")) return null;
			const retryLabel = t("desktop.update.retry");
			const copy = state === void 0 ? {
				label: retryLabel,
				detail: retryLabel
			} : updateCopy(state, t);
			const label = failed ? retryLabel : copy.label;
			const error = failed || state?.phase === "error";
			const busy = opening || state !== void 0 && BUSY_PHASES.has(state.phase);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
				label: failed ? retryLabel : copy.detail,
				side: "top",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
					type: "button",
					className: DesktopUpdateIndicator_module_css_default.indicator,
					"aria-label": label,
					"aria-disabled": busy,
					onClick: () => {
						if (!busy) onOpen();
					},
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: DesktopUpdateIndicator_module_css_default.icon,
						"aria-hidden": "true",
						children: error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: DesktopUpdateIndicator_module_css_default.errorDot }) : busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLoadingOutlineRegular, {
							className: DesktopUpdateIndicator_module_css_default.spinner,
							size: 14
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconDownloadOutlineRegular, { size: 14 })
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label })]
				})
			});
		}
		/**
		* @param props - Framework-bound carrier and connection state.
		* @returns A non-interactive brand-blue notification on the sidebar expand button.
		*/
		function DesktopUpdateBadge({ useDesktopUpdate, useConnectionState, t }) {
			const { presentation: state, failed } = useDesktopUpdate((value) => value);
			const connection = useConnectionState((value) => value);
			if ((connection === "disconnected" || connection === "connecting") && state?.phase !== "installing" || !failed && (state === void 0 || state.phase === "idle")) return null;
			const retryLabel = t("desktop.update.retry");
			const copy = state === void 0 ? {
				label: retryLabel,
				detail: retryLabel
			} : updateCopy(state, t);
			const label = failed ? retryLabel : copy.label;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
				label: failed ? label : copy.detail,
				side: "right",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					role: "img",
					"aria-label": label,
					className: DesktopUpdateIndicator_module_css_default.badge
				})
			});
		}
		//#endregion
		//#region src/client/SettingsRoot.tsx
		/**
		* Settings shell root: the sidebar-foot trigger row plus the centered modal
		* panel (figma 2552:26025, 760x500) with the section nav rail. The shell is
		* a pure composition face — slot-owned text (trigger label, panel title,
		* close label, sections) arrives from registrants through slots; accessible
		* names resolve from localized content (trigger: shell locale; dialog:
		* aria-labelledby the title node; close: visually-hidden slot text). Modal
		* open state and the active section id belong to the declared owner store;
		* the onboarding coordinator mounts exactly one ordered registrant while the
		* sessions-derived empty-Hero fact is active. Visible dialog chrome belongs
		* to the step, so a mounted-but-deciding step paints nothing here.
		*/
		const RECOVERY_CONFIRMATION_MS = 2e3;
		/** Minimum visible time for the connecting pill; shorter attempts read as flicker. */
		const CONNECTING_MIN_VISIBLE_MS = 800;
		/** Nav glyph by section id; unknown ids fall back to the settings gear. */
		function navIcon(id) {
			if (id === "account") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
			if (id === "models") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconDataOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
			if (id === "agent-presets") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconAgentPresetOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
			if (id === "plugins") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPersonalizationOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
			if (id === "archived-sessions") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconArchiveOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconSettingsOutlineMedium, {
				className: SettingsRoot_module_css_default.navIcon,
				size: 16
			});
		}
		/**
		* Body-portaled modal layer: full-viewport mask + centered panel. Close paths: the
		* header button, a mask click, and document-level Escape (mounted only while
		* open, so the listener lifetime is the panel's).
		*/
		function SettingsPanel({ rows, renderSlot, activeId, onSelect, onClose, openSection, navigation }) {
			const visibleRows = rows.filter((row) => row.id !== "account");
			const active = rows.find((r) => r.id === activeId)?.id ?? visibleRows[0]?.id;
			const titleId = (0, react.useId)();
			const panel = (0, react.useRef)(null);
			(0, _deepseek_ai_dsh_client_ui_primitives.useModalLayer)(panel, true, onClose);
			return (0, react_dom.createPortal)(/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: SettingsRoot_module_css_default.overlay,
				role: "presentation",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: SettingsRoot_module_css_default.mask,
					"aria-hidden": "true",
					onClick: onClose
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					ref: panel,
					tabIndex: -1,
					"data-shortcut-modal": "settings",
					className: SettingsRoot_module_css_default.panel,
					role: "dialog",
					"aria-modal": "true",
					"aria-labelledby": titleId,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("nav", {
						className: SettingsRoot_module_css_default.nav,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: SettingsRoot_module_css_default.navTitle,
							id: titleId,
							tabIndex: -1,
							"data-modal-autofocus": active === void 0 ? "" : void 0,
							children: renderSlot("settings.header", {})
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: SettingsRoot_module_css_default.navList,
							children: visibleRows.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: clsx(SettingsRoot_module_css_default.navCell, row.id === active && SettingsRoot_module_css_default.active),
								"aria-current": row.id === active ? "true" : void 0,
								"data-modal-autofocus": row.id === active ? "" : void 0,
								onClick: () => {
									onSelect(row.id);
								},
								children: [navIcon(row.id), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: SettingsRoot_module_css_default.navLabel,
									children: row.label
								})]
							}, row.id))
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: SettingsRoot_module_css_default.content,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: SettingsRoot_module_css_default.header,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: SettingsRoot_module_css_default.actions,
								children: renderSlot("settings.action", {})
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: SettingsRoot_module_css_default.close,
								onClick: onClose,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconCloseOutlineRegular, { size: 14 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: SettingsRoot_module_css_default.hiddenLabel,
									children: renderSlot("settings.close", {})
								})]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: SettingsRoot_module_css_default.options,
							children: active !== void 0 && renderSlot("settings.section", {
								close: onClose,
								openSection,
								navigation
							}, { only: active })
						})]
					})]
				})]
			}), document.body);
		}
		/**
		* Render the settings trigger and panel.
		* @param props - composed slot props (contract/slots.ts).
		* @returns the settings shell element tree.
		*/
		function SettingsRoot(props) {
			const { wide, reconnect, useConnectionState, useSections, useOnboardingSteps, useSessions, renderSlot, t, useDesktopUpdate, openDesktopUpdate, useStore, actions, useShortcuts, requestOpen, requestClose, requestSelect, requestOpenSection } = props;
			const { open, activeId, navigation } = useStore((state) => state);
			const shortcut = useShortcuts((rows) => rows.find((row) => row.id === "settings.open"));
			const close = requestClose;
			const openSection = requestOpenSection;
			const [requestedOnboarding, setRequestedOnboarding] = (0, react.useState)();
			const [completedOnboarding, setCompletedOnboarding] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const [showRecovery, setShowRecovery] = (0, react.useState)(false);
			const [holdConnecting, setHoldConnecting] = (0, react.useState)(false);
			const connectingShownAt = (0, react.useRef)(void 0);
			const rows = useSections((s) => s);
			const desktopUpdate = useDesktopUpdate((state) => state);
			const connectionState = useConnectionState((state) => state);
			const previousConnectionState = (0, react.useRef)(connectionState);
			const onboardingSteps = useOnboardingSteps((s) => s);
			const onboardingActive = useSessions((state) => {
				const main = Object.values(state.byId).find((session) => (session.retainedBy.mainView ?? 0) > 0);
				return state.phase === "ready" && (main === void 0 || main.blank);
			});
			const onboardingStep = requestedOnboarding !== void 0 ? onboardingSteps.find((step) => step.id === requestedOnboarding) : onboardingActive ? onboardingSteps.find((step) => !completedOnboarding.has(step.id)) : void 0;
			(0, react.useEffect)(() => {
				if (onboardingActive) return;
				setCompletedOnboarding(/* @__PURE__ */ new Set());
			}, [onboardingActive]);
			const onboardingStepSeen = (0, react.useRef)(onboardingStep);
			(0, react.useEffect)(() => {
				const appeared = onboardingStepSeen.current === void 0 && onboardingStep !== void 0;
				onboardingStepSeen.current = onboardingStep;
				if (appeared && open) actions.close();
			}, [
				onboardingStep,
				open,
				actions
			]);
			(0, react.useLayoutEffect)(() => {
				const previous = previousConnectionState.current;
				previousConnectionState.current = connectionState;
				if (connectionState !== "connected") {
					setShowRecovery(false);
					return;
				}
				if (previous !== "disconnected" && previous !== "connecting") return;
				setShowRecovery(true);
			}, [connectionState]);
			(0, react.useLayoutEffect)(() => {
				if (!showRecovery || holdConnecting) return;
				const timeout = window.setTimeout(() => {
					setShowRecovery(false);
				}, RECOVERY_CONFIRMATION_MS);
				return () => {
					window.clearTimeout(timeout);
				};
			}, [showRecovery, holdConnecting]);
			(0, react.useLayoutEffect)(() => {
				if (connectionState === "connecting") {
					connectingShownAt.current = Date.now();
					return;
				}
				const shownAt = connectingShownAt.current;
				if (shownAt === void 0) return;
				connectingShownAt.current = void 0;
				const remaining = CONNECTING_MIN_VISIBLE_MS - (Date.now() - shownAt);
				if (remaining <= 0) return;
				setHoldConnecting(true);
				const timeout = window.setTimeout(() => {
					setHoldConnecting(false);
				}, remaining);
				return () => {
					window.clearTimeout(timeout);
					setHoldConnecting(false);
				};
			}, [connectionState]);
			const completeOnboardingStep = (0, react.useCallback)((id) => {
				setRequestedOnboarding(void 0);
				setCompletedOnboarding((previous) => {
					if (previous.has(id)) return previous;
					return new Set([...previous, id]);
				});
			}, []);
			let connectionIndicator;
			if (connectionState === "connecting" || holdConnecting) connectionIndicator = "connecting";
			else if (connectionState === "disconnected") connectionIndicator = "disconnected";
			else if (showRecovery) connectionIndicator = "recovered";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
				/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: clsx(SettingsRoot_module_css_default.triggerRow, !wide && SettingsRoot_module_css_default.railRow),
					style: props.triggerHidden ? { display: "none" } : void 0,
					children: [
						renderSlot("settings.launcher", {
							wide,
							settingsOpen: open,
							openSettings: requestOpen,
							...shortcut?.keys.length ? { settingsShortcut: {
								keys: shortcut.keys,
								aria: shortcut.aria
							} } : {},
							openOnboarding: (id) => {
								if (close()) setRequestedOnboarding(id);
							}
						}, { fallback: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
							disabled: open,
							label: t("trigger"),
							shortcutKeys: shortcut?.keys,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: clsx(SettingsRoot_module_css_default.trigger, !wide && SettingsRoot_module_css_default.rail),
								"aria-label": t("trigger"),
								"aria-keyshortcuts": shortcut?.aria,
								"aria-haspopup": "dialog",
								"aria-expanded": open,
								onClick: () => {
									requestOpen();
								},
								children: renderSlot("settings.trigger", { wide })
							})
						}) }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.ConnectionIndicator, {
							state: wide && desktopUpdate.presentation?.phase !== "installing" ? connectionIndicator : void 0,
							disconnectedLabel: t("connection.error"),
							connectingLabel: t("connection.connecting"),
							recoveredLabel: t("connection.connected"),
							reconnectActionLabel: t("connection.reconnect"),
							restartActionLabel: t("connection.restart"),
							onReconnect: reconnect
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(DesktopUpdateIndicator, {
							wide,
							hidden: connectionIndicator !== void 0 && desktopUpdate.presentation?.phase !== "installing",
							t,
							view: desktopUpdate,
							onOpen: openDesktopUpdate
						})
					]
				}),
				open && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SettingsPanel, {
					rows,
					renderSlot,
					activeId,
					onSelect: requestSelect,
					onClose: close,
					openSection,
					navigation
				}),
				onboardingStep !== void 0 && renderSlot("settings.onboarding", {
					stepId: onboardingStep.id,
					explicit: requestedOnboarding !== void 0,
					complete: () => {
						completeOnboardingStep(onboardingStep.id);
					},
					openSection
				}, { only: onboardingStep.id })
			] });
		}
		//#endregion
		//#region src/client/desktop-update-source.ts
		/** Client-owned observation of the optional Desktop preload. */
		/** Owns one preload subscription across both sidebar locations. */
		var DesktopUpdateSource = class {
			bridge;
			/** Framework-observed carrier status shared by both sidebar controls. */
			store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({
				failed: false,
				opening: false
			});
			live = true;
			received = false;
			unsubscribe;
			/** @param bridge - Optional isolated Electron API, absent in ordinary browsers. */
			constructor(bridge) {
				this.bridge = bridge;
				this.unsubscribe = bridge?.subscribe((presentation) => {
					if (!this.live) return;
					this.received = true;
					this.store.set({
						...this.store.getSnapshot(),
						presentation,
						failed: false
					});
				});
				bridge?.status().then((presentation) => {
					if (this.live && !this.received) this.store.set({
						...this.store.getSnapshot(),
						presentation
					});
				}, () => {
					if (this.live && !this.received) this.store.set({
						...this.store.getSnapshot(),
						failed: true
					});
				});
			}
			/** Invoke one user action; subsequent clicks join the shell-owned operation. */
			open() {
				if (!this.live || this.bridge === void 0) return;
				const state = this.store.getSnapshot();
				if (state.opening || state.presentation !== void 0 && [
					"checking",
					"downloading",
					"verifying",
					"installing"
				].includes(state.presentation.phase)) return;
				this.store.set({
					...state,
					opening: true
				});
				this.bridge.open().catch(() => {
					if (this.live) this.store.set({
						...this.store.getSnapshot(),
						failed: true
					});
				}).finally(() => {
					if (this.live) this.store.set({
						...this.store.getSnapshot(),
						opening: false
					});
				});
			}
			/** Detach the carrier and ignore any pending status or action completion. */
			dispose() {
				this.live = false;
				this.unsubscribe?.();
			}
		};
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/chrome.module.css.mjs
		const css$5 = ".kd-awa_triggerLabel{white-space:nowrap;overflow:hidden}";
		const tagId$5 = "@deepseek-ai/dsh-client-ui-settings-general/chrome.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$5) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$5;
			tag.textContent = css$5;
			document.head.appendChild(tag);
		}
		var chrome_module_css_default = { "triggerLabel": "kd-awa_triggerLabel" };
		//#endregion
		//#region src/client/chrome.tsx
		/**
		* Shell chrome content registered into the shell's trigger/header seats: the
		* trigger row icon + label (figma sidebar foot) and the panel title text.
		* The shell renders the surrounding chrome (button, nav heading row) and
		* reads each entry's `label` option for aria text.
		*/
		/**
		* Render the trigger row content (icon; label only in the wide column).
		* @param props - composed slot props.
		* @returns the trigger content fragment.
		*/
		function TriggerContent({ wide, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconSettingsOutlineMedium, { size: wide ? 16 : 18 }), wide && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: chrome_module_css_default.triggerLabel,
				children: t("trigger")
			})] });
		}
		/**
		* Render the panel title text.
		* @param props - composed slot props.
		* @returns the title text node.
		*/
		function HeaderContent({ t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: t("title") });
		}
		/**
		* Render the close button's visually-hidden label text.
		* @param props - composed slot props.
		* @returns the label text node.
		*/
		function CloseLabel({ t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(react_jsx_runtime.Fragment, { children: t("close") });
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/GeneralSection.module.css.mjs
		const css$4 = ".zMS7kG_section{flex-direction:column;width:100%;display:flex}.zMS7kG_section>[data-slot=\"settings.general.item\"]>:last-child{border-bottom:none}";
		const tagId$4 = "@deepseek-ai/dsh-client-ui-settings-general/GeneralSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$4) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$4;
			tag.textContent = css$4;
			document.head.appendChild(tag);
		}
		var GeneralSection_module_css_default = { "section": "zMS7kG_section" };
		//#endregion
		//#region src/client/GeneralSection.tsx
		/**
		* Render the General section content column.
		* @param props - composed slot props (contract/slots.ts).
		* @returns the section element tree.
		*/
		function GeneralSection({ renderSlot }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: GeneralSection_module_css_default.section,
				children: renderSlot("settings.general.item", {})
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/ArchivedSessionsSection.module.css.mjs
		const css$3 = ".oYvuXa_section{flex-direction:column;gap:12px;min-width:0;font-size:14px;line-height:22px;display:flex}.oYvuXa_title{font:inherit;margin:0;font-weight:600}.oYvuXa_tools{flex-wrap:wrap;align-items:center;gap:8px;display:flex}.oYvuXa_search{flex:180px;min-width:0}.oYvuXa_list{margin:0;padding:0;list-style:none}.oYvuXa_row{justify-content:space-between;align-items:center;gap:12px;padding:8px 0;display:flex}.oYvuXa_row+.oYvuXa_row{border-top:.5px solid var(--dsw-alias-border-l4)}.oYvuXa_detail{overflow-wrap:anywhere;min-width:0}.oYvuXa_rowTitle{color:var(--dsw-alias-label-primary)}.oYvuXa_shortId,.oYvuXa_metadata,.oYvuXa_status{color:var(--dsw-alias-label-secondary)}.oYvuXa_metadata{flex-wrap:wrap;column-gap:10px;font-size:12px;line-height:18px;display:flex}.oYvuXa_restore{color:var(--dsw-alias-link);flex-shrink:0}.oYvuXa_status{margin:0}";
		const tagId$3 = "@deepseek-ai/dsh-client-ui-settings-general/ArchivedSessionsSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$3) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$3;
			tag.textContent = css$3;
			document.head.appendChild(tag);
		}
		var ArchivedSessionsSection_module_css_default = {
			"detail": "oYvuXa_detail",
			"list": "oYvuXa_list",
			"metadata": "oYvuXa_metadata",
			"restore": "oYvuXa_restore",
			"row": "oYvuXa_row",
			"rowTitle": "oYvuXa_rowTitle",
			"search": "oYvuXa_search",
			"section": "oYvuXa_section",
			"shortId": "oYvuXa_shortId",
			"status": "oYvuXa_status",
			"title": "oYvuXa_title",
			"tools": "oYvuXa_tools"
		};
		//#endregion
		//#region src/client/ArchivedSessionsSection.tsx
		/** Archived conversations use the existing workspace list and restore operation. */
		/** Render the native archive list without changing the selected conversation. */
		function ArchivedSessionsSection({ useWorkspaces, useSessions, unarchive, refreshMetadata, t }) {
			const workspaces = useWorkspaces((state) => state);
			const sessions = useSessions((state) => state);
			const archived = workspaces.archivedSessionIds;
			const [query, setQuery] = (0, react.useState)("");
			const [oldest, setOldest] = (0, react.useState)(false);
			const [sortOpen, setSortOpen] = (0, react.useState)(false);
			const [pending, setPending] = (0, react.useState)(null);
			const [failed, setFailed] = (0, react.useState)(null);
			const busy = (0, react.useRef)(false);
			const reading = workspaces.phase === "pending" && workspaces.state !== "error" || workspaces.state === "loading" || sessions.phase === "pending" && sessions.state !== "error" || sessions.state === "loading" || pending?.kind === "refresh";
			const readFailed = workspaces.state === "error" || sessions.state === "error" || failed === "refresh";
			const dates = new Intl.DateTimeFormat(t("archived.dateLocale"), {
				dateStyle: "medium",
				timeStyle: "short"
			});
			const rows = archived.map((id) => {
				const session = sessions.byId[id];
				const title = session?.title?.trim();
				const workspace = workspaces.items.find((item) => item.sessionIds.includes(id));
				const workspaceLabel = workspace?.title?.trim() || workspace?.path;
				let prefixLength = Math.min(8, id.length);
				while (prefixLength < id.length && archived.some((other) => other !== id && other.startsWith(id.slice(0, prefixLength)))) prefixLength += 1;
				const shortId = id.slice(0, prefixLength);
				const updatedAt = session && session.updatedAt > 0 && Number.isFinite(new Date(session.updatedAt).getTime()) ? session.updatedAt : 0;
				return {
					id,
					title,
					displayTitle: title || t("archived.fallbackTitle", { id: shortId }),
					workspaceLabel,
					shortId,
					updatedAt
				};
			});
			const titles = /* @__PURE__ */ new Map();
			for (const row of rows) if (row.title) titles.set(row.title, (titles.get(row.title) ?? 0) + 1);
			const needle = query.trim().toLocaleLowerCase();
			const visible = rows.filter((row) => [
				row.displayTitle,
				row.workspaceLabel,
				row.id
			].some((value) => value?.toLocaleLowerCase().includes(needle))).sort((a, b) => a.updatedAt && b.updatedAt ? (oldest ? a.updatedAt - b.updatedAt : b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id) : Number(Boolean(b.updatedAt)) - Number(Boolean(a.updatedAt)) || a.id.localeCompare(b.id));
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: ArchivedSessionsSection_module_css_default.section,
				"aria-label": t("archived.nav"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
						className: ArchivedSessionsSection_module_css_default.title,
						children: t("archived.nav")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ArchivedSessionsSection_module_css_default.tools,
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Input, {
								type: "search",
								className: ArchivedSessionsSection_module_css_default.search ?? "",
								icon: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconSearchOutlineRegular, {}),
								"aria-label": t("archived.search"),
								placeholder: t("archived.search"),
								value: query,
								onChange: (event) => setQuery(event.target.value)
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Menu, {
								open: sortOpen,
								onClose: () => setSortOpen(false),
								selectedId: oldest ? "oldest" : "recent",
								items: [{
									id: "recent",
									label: t("archived.recent")
								}, {
									id: "oldest",
									label: t("archived.oldest")
								}],
								onSelect: (id) => {
									setOldest(id === "oldest");
									setSortOpen(false);
								},
								anchor: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.Button, {
									variant: "outline",
									size: "sm",
									"aria-haspopup": "menu",
									"aria-expanded": sortOpen,
									onClick: () => setSortOpen((value) => !value),
									children: [t(oldest ? "archived.oldest" : "archived.recent"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {})]
								})
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								size: "sm",
								disabled: pending !== null,
								"aria-busy": pending?.kind === "refresh",
								onClick: () => {
									if (busy.current) return;
									busy.current = true;
									setPending({ kind: "refresh" });
									setFailed(null);
									refreshMetadata().catch(() => {
										setFailed("refresh");
									}).finally(() => {
										busy.current = false;
										setPending(null);
									});
								},
								children: t("archived.refresh")
							})
						]
					}),
					reading && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						className: ArchivedSessionsSection_module_css_default.status,
						children: t(archived.length ? "archived.refreshing" : "archived.loading")
					}),
					workspaces.state === "error" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						className: ArchivedSessionsSection_module_css_default.status,
						children: t("archived.readFailed")
					}),
					(sessions.state === "error" || failed === "refresh") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						className: ArchivedSessionsSection_module_css_default.status,
						children: t("archived.metadataFailed")
					}),
					!reading && !readFailed && archived.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("archived.empty")
					}),
					!reading && !readFailed && archived.length > 0 && visible.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("archived.noResults")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						className: ArchivedSessionsSection_module_css_default.list,
						children: visible.map((row) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
							className: ArchivedSessionsSection_module_css_default.row,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ArchivedSessionsSection_module_css_default.detail,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: ArchivedSessionsSection_module_css_default.rowTitle,
									children: [row.displayTitle, row.title && (titles.get(row.title) ?? 0) > 1 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: ArchivedSessionsSection_module_css_default.shortId,
										children: [" · ", row.shortId]
									})]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: ArchivedSessionsSection_module_css_default.metadata,
									children: [
										row.workspaceLabel && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: row.workspaceLabel }),
										row.updatedAt > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("time", {
											dateTime: new Date(row.updatedAt).toISOString(),
											children: dates.format(row.updatedAt)
										}),
										(!row.title || !row.workspaceLabel || row.updatedAt <= 0) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("archived.unconfirmed") })
									]
								})]
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								size: "sm",
								className: ArchivedSessionsSection_module_css_default.restore,
								disabled: pending !== null,
								"aria-busy": pending?.kind === "restore" && pending.id === row.id,
								onClick: () => {
									if (busy.current) return;
									busy.current = true;
									setPending({
										kind: "restore",
										id: row.id
									});
									setFailed(null);
									unarchive(row.id).catch(() => {
										setFailed("restore");
									}).finally(() => {
										busy.current = false;
										setPending(null);
									});
								},
								children: t("archived.restore")
							})]
						}, row.id))
					}),
					failed === "restore" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						className: ArchivedSessionsSection_module_css_default.status,
						children: t("archived.failed")
					})
				]
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/CurrentVersionRow.module.css.mjs
		const css$2 = ".an3foq_row{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;padding:16px 0;font-size:14px;line-height:22px}";
		const tagId$2 = "@deepseek-ai/dsh-client-ui-settings-general/CurrentVersionRow.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$2;
			tag.textContent = css$2;
			document.head.appendChild(tag);
		}
		var CurrentVersionRow_module_css_default = { "row": "an3foq_row" };
		//#endregion
		//#region src/client/CurrentVersionRow.tsx
		/**
		* Render the version embedded by the client build; partial builds without metadata omit the row.
		* @param props - runtime share and localized copy.
		* @returns the current release label, or nothing when build metadata is absent.
		*/
		function CurrentVersionRow({ t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: CurrentVersionRow_module_css_default.row,
				children: t("general.currentVersion", { version: "0.1.7-rc.2" })
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/DeveloperToolsRow.module.css.mjs
		const css$1 = ".wnnD6G_row{border-bottom:.5px solid var(--dsw-alias-border-l2);justify-content:space-between;align-items:center;gap:24px;padding:16px 0;display:flex}.wnnD6G_title{font-size:14px;line-height:20px}.wnnD6G_description{color:var(--dsw-alias-label-secondary);margin-top:4px;font-size:12px;line-height:18px}";
		const tagId$1 = "@deepseek-ai/dsh-client-ui-settings-general/DeveloperToolsRow.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			document.head.appendChild(tag);
		}
		var DeveloperToolsRow_module_css_default = {
			"description": "wnnD6G_description",
			"row": "wnnD6G_row",
			"title": "wnnD6G_title"
		};
		//#endregion
		//#region src/client/DeveloperToolsRow.tsx
		/** General Settings control for shared developer-tool visibility and previews. */
		/**
		* Render the developer-tool toggle.
		* @param props - accepted preference, writer and localized copy.
		* @returns the General Settings row.
		*/
		function DeveloperToolsRow({ useDeveloperTools, setEnabled, t }) {
			const enabled = useDeveloperTools((value) => value);
			const [busy, setBusy] = (0, react.useState)(false);
			const [failed, setFailed] = (0, react.useState)(false);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: DeveloperToolsRow_module_css_default.row,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: DeveloperToolsRow_module_css_default.title,
						children: t("developerTools.title")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: DeveloperToolsRow_module_css_default.description,
						children: t("developerTools.description")
					}),
					failed && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						role: "alert",
						children: t("developerTools.error")
					})
				] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Switch, {
					checked: enabled,
					disabled: busy,
					label: t("developerTools.title"),
					onChange: (next) => {
						setFailed(false);
						setBusy(true);
						setEnabled(next).catch(() => {
							setFailed(true);
						}).finally(() => {
							setBusy(false);
						});
					}
				})]
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-general/src/client/SettingsDocumentAction.module.css.mjs
		const css = "._0vDnKa_action{align-items:center;gap:8px;min-width:0;display:flex}._0vDnKa_error{max-width:180px;color:var(--dsw-alias-state-error-primary);text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:18px;overflow:hidden}";
		const tagId = "@deepseek-ai/dsh-client-ui-settings-general/SettingsDocumentAction.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-general";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var SettingsDocumentAction_module_css_default = {
			"action": "_0vDnKa_action",
			"error": "_0vDnKa_error"
		};
		//#endregion
		//#region src/client/SettingsDocumentAction.tsx
		/** Optional settings-header action for opening a file-backed Host document. */
		/**
		* Render the open-document action only after Host metadata confirms document availability.
		* @param props - header owner props, localized copy, and injected document state.
		* @returns the action, or null while unavailable or unresolved.
		*/
		function SettingsDocumentAction({ controller, useSnapshot, t }) {
			const state = useSnapshot((snapshot) => snapshot);
			(0, react.useEffect)(() => {
				controller.load();
			}, [controller]);
			if (state.status !== "ready") return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: SettingsDocumentAction_module_css_default.action,
				children: [state.error === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: SettingsDocumentAction_module_css_default.error,
					role: "alert",
					children: t("openDocument.error")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
					variant: "outline",
					size: "sm",
					disabled: state.opening,
					onClick: () => {
						controller.open();
					},
					children: t("openDocument")
				})]
			});
		}
		//#endregion
		//#region src/client/settings-document-store.ts
		/** Derives local-document availability from the shared mirror and invokes the pathless Host-owned open operation. */
		var SettingsDocumentStore = class {
			ctx;
			describeFace;
			/** uSES-safe state source shared by the registered header action. */
			store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({
				status: "idle",
				opening: false,
				error: null
			});
			following;
			/**
			* @param ctx - the plugin's context, whose loopback `remote.settings`
			* namespace opens the provider document.
			* @param describeFace - the shared mirror's describe face (`hasDocument` source).
			*/
			constructor(ctx, describeFace) {
				this.ctx = ctx;
				this.describeFace = describeFace;
			}
			/**
			* Begin following the mirror (idempotent) and reflect whether the current
			* provider owns a local document.
			* @returns settlement once the snapshot reflects the mirror.
			*/
			async load() {
				this.following ??= this.describeFace.subscribe(() => {
					this.derive();
				});
				this.store.update((state) => {
					state.status = "loading";
					state.error = null;
				});
				await this.describeFace.ensure();
				this.derive();
			}
			/**
			* Open the loaded document once; concurrent gestures collapse behind the in-flight action.
			* @returns after the native-open request settles, or immediately when unavailable/already opening.
			*/
			async open() {
				const current = this.store.getSnapshot();
				if (current.status !== "ready" || current.opening) return;
				this.store.update((state) => {
					state.opening = true;
					state.error = null;
				});
				try {
					const result = await this.ctx.remote.settings.openSettingsDocument();
					if (!result.ok) {
						const { message } = result.error;
						this.store.update((state) => {
							state.error = message;
						});
					}
				} finally {
					this.store.update((state) => {
						state.opening = false;
					});
				}
			}
			/** Stop following the mirror. */
			dispose() {
				this.following?.();
				this.following = void 0;
			}
			derive() {
				const mirrored = this.describeFace.getSnapshot();
				if (mirrored.view === void 0) {
					if (mirrored.error !== null) this.store.update((state) => {
						state.status = "unavailable";
						state.error = mirrored.error;
					});
					return;
				}
				const { hasDocument } = mirrored.view;
				this.store.update((state) => {
					state.status = hasDocument ? "ready" : "unavailable";
					state.error = null;
				});
			}
		};
		//#endregion
		//#region src/client/locales.ts
		/** Shell chrome and General-nav dictionaries; feature rows own their copy. */
		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
			"trigger": "设置",
			"shortcut.open": "打开设置",
			"desktop.update.available": "新版本",
			"desktop.update.checking": "正在检查更新…",
			"desktop.update.progress": "{percent}%",
			"desktop.update.verifying": "正在校验更新文件…",
			"desktop.update.installing": "正在准备重启…",
			"desktop.update.ready": "安装并重启",
			"desktop.update.retry": "重试更新",
			"desktop.update.versionDetail": "{label} — V{version}",
			"desktop.update.downloadDetail": "正在下载更新：{percent}%\n目标版本：V{version}",
			"desktop.update.checkFailed": "检查更新失败，请稍后重试。",
			"desktop.update.downloadFailed": "下载更新失败，请重试。",
			"desktop.update.installFailed": "安装更新失败，请稍后重试。",
			"desktop.update.checkNetworkFailed": "检查更新失败，请稍后重试。网络连接异常，请检查网络后重试。",
			"desktop.update.downloadNetworkFailed": "下载更新失败，请重试。网络连接异常，请检查网络后重试。",
			"desktop.update.installNetworkFailed": "安装更新失败，请稍后重试。网络连接异常，请检查网络后重试。",
			"desktop.update.stopFailed": "未能安全停止任务，更新未安装。请稍后重试。",
			"desktop.update.tasksChanged": "有新任务开始，请重新确认更新。",
			"desktop.update.tasksUnavailable": "无法确认任务状态，请在工作区就绪后重试更新。",
			"title": "设置",
			"close": "关闭",
			"openDocument": "打开配置文件",
			"openDocument.error": "无法打开配置文件",
			"general.nav": "通用设置",
			"archived.nav": "已归档对话",
			"archived.empty": "暂无已归档对话",
			"archived.restore": "取消归档",
			"archived.failed": "取消归档失败，请重试。",
			"archived.search": "搜索已归档对话",
			"archived.recent": "最近更新",
			"archived.oldest": "最早更新",
			"archived.refresh": "刷新会话信息",
			"archived.loading": "正在读取已归档对话…",
			"archived.refreshing": "正在刷新，已有列表已保留…",
			"archived.readFailed": "归档列表读取失败，请检查连接。",
			"archived.metadataFailed": "会话信息读取失败，请重试刷新会话信息。",
			"archived.noResults": "未找到匹配的已归档对话",
			"archived.fallbackTitle": "会话 {id}",
			"archived.unconfirmed": "信息待确认",
			"archived.dateLocale": "zh-CN",
			"general.currentVersion": "当前版本：{version}",
			"developerTools.title": "代码工作工具",
			"developerTools.error": "保存失败，请重试",
			"developerTools.description": "开启后显示轨迹、本轮代码差异，新对话中的 Agent 预设切换",
			"connection.error": "连接异常，刷新重试",
			"connection.connecting": "重新连接中",
			"connection.connected": "连接成功",
			"connection.reconnect": "连接异常，点击立即重连",
			"connection.restart": "连接中断，正在重试，点击立即重连"
		};
		/** English dictionary, checked complete against the zh key set. */
		const en = {
			"trigger": "Settings",
			"shortcut.open": "Open settings",
			"desktop.update.available": "Update",
			"desktop.update.checking": "Checking for updates…",
			"desktop.update.progress": "{percent}%",
			"desktop.update.verifying": "Verifying update files…",
			"desktop.update.installing": "Preparing to restart…",
			"desktop.update.ready": "Install and Restart",
			"desktop.update.retry": "Retry update",
			"desktop.update.versionDetail": "{label} — V{version}",
			"desktop.update.downloadDetail": "Downloading update: {percent}%\nTarget version: V{version}",
			"desktop.update.checkFailed": "Could not check for updates. Please try again later.",
			"desktop.update.downloadFailed": "Could not download the update. Please try again.",
			"desktop.update.installFailed": "Could not install the update. Please try again later.",
			"desktop.update.checkNetworkFailed": "Could not check for updates. Please try again later. The connection was interrupted. Check your network and try again.",
			"desktop.update.downloadNetworkFailed": "Could not download the update. Please try again. The connection was interrupted. Check your network and try again.",
			"desktop.update.installNetworkFailed": "Could not install the update. Please try again later. The connection was interrupted. Check your network and try again.",
			"desktop.update.stopFailed": "Tasks could not be stopped safely. The update was not installed. Please try again later.",
			"desktop.update.tasksChanged": "New tasks started. Review the update confirmation again.",
			"desktop.update.tasksUnavailable": "Task status is unavailable. Try updating again when the workspace is ready.",
			"title": "Settings",
			"close": "Close",
			"openDocument": "Open configuration file",
			"openDocument.error": "Could not open configuration file",
			"general.nav": "General",
			"archived.nav": "Archived conversations",
			"archived.empty": "No archived conversations",
			"archived.restore": "Unarchive",
			"archived.failed": "Could not unarchive. Please try again.",
			"archived.search": "Search archived conversations",
			"archived.recent": "Recently updated",
			"archived.oldest": "Oldest updated",
			"archived.refresh": "Refresh conversation details",
			"archived.loading": "Loading archived conversations…",
			"archived.refreshing": "Refreshing; the previous list is retained…",
			"archived.readFailed": "Could not read the archive list. Check the connection.",
			"archived.metadataFailed": "Could not read conversation details. Try refreshing them again.",
			"archived.noResults": "No matching archived conversations",
			"archived.fallbackTitle": "Conversation {id}",
			"archived.unconfirmed": "Details unconfirmed",
			"archived.dateLocale": "en-US",
			"general.currentVersion": "Current version: {version}",
			"developerTools.title": "Coding Tools",
			"developerTools.error": "Could not save. Please try again.",
			"developerTools.description": "Shows trajectory, code diffs, and Agent preset switching in new chats",
			"connection.error": "Disconnected",
			"connection.connecting": "Reconnecting",
			"connection.connected": "Connected",
			"connection.reconnect": "Disconnected, reconnect now",
			"connection.restart": "Reconnecting, reconnect now"
		};
		//#endregion
		//#region src/client/index.ts
		/** Dictionary namespace owned by this plugin (shell chrome + General copy). */
		const NS = "settings";
		/**
		* Required services (cordis fiber inject). The target slots are declared by
		* ui-settings' apply, whose activation order relative to this one is NOT
		* constrained; registrations depend on their slots through `slots.inject()`.
		*/
		const inject = [
			"slots",
			"locale",
			"connection",
			"remote",
			"remote.settings",
			"configForms",
			"shortcuts",
			"layout",
			"uiWorkspace",
			"sessions"
		];
		/**
		* Register the `settings` dictionaries, the chrome content, and the General
		* section, each once its slot declaration is on the ledger.
		* @param ctx - client root context.
		*/
		function apply(ctx) {
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "developer-tools",
				order: 15,
				locale: NS,
				inject: () => ({
					hooks: { developerTools: ctx.configForms.developerTools.enabled },
					setEnabled: (enabled) => ctx.configForms.developerTools.setEnabled(enabled)
				})
			}, DeveloperToolsRow));
			ctx.slots.inject("settings.general.item", () => ctx.slots.register({
				name: "settings.general.item",
				id: "current-version",
				order: 100,
				locale: NS
			}, CurrentVersionRow));
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "ui-settings-general: dictionaries");
			const connection = ctx.get("connection");
			const carrier = globalThis.dshDesktop;
			const desktopUpdate = new DesktopUpdateSource(carrier?.protocolVersion === 1 ? carrier.updates : void 0);
			ctx.effect(() => () => {
				desktopUpdate.dispose();
			}, "ui-settings-general: desktop update carrier");
			ctx.slots.inject("sidebar.toggle.badge", () => ctx.slots.register({
				name: "sidebar.toggle.badge",
				locale: NS,
				inject: () => ({ hooks: {
					desktopUpdate: desktopUpdate.store,
					connectionState: connection.state
				} })
			}, DesktopUpdateBadge));
			const t = ctx.locale.bind(NS);
			const documentController = ctx.remote.$host.isLoopback ? new SettingsDocumentStore(ctx, ctx.configForms.describe()) : void 0;
			const documentInjected = documentController === void 0 ? void 0 : () => ({
				controller: documentController,
				hooks: { snapshot: documentController.store }
			});
			ctx.effect(() => () => {
				documentController?.dispose();
			}, "ui-settings-general: document action directory");
			let rowsVersion = -1;
			let rowsRevision = -1;
			let rows = [];
			let onboardingVersion = -1;
			let onboardingSteps = [];
			const shellInjected = (navigation) => ({
				...navigation,
				openDesktopUpdate: () => {
					desktopUpdate.open();
				},
				reconnect: () => {
					connection.reconnect();
				},
				hooks: {
					shortcuts: ctx.shortcuts.catalog,
					desktopUpdate: desktopUpdate.store,
					connectionState: connection.state,
					sections: {
						getSnapshot: () => {
							const version = ctx.slots.getVersion("settings.section");
							const revision = ctx.locale.getSnapshot().revision;
							if (version !== rowsVersion || revision !== rowsRevision) {
								rowsVersion = version;
								rowsRevision = revision;
								rows = ctx.slots.entries("settings.section").map((e) => ({
									/* v8 ignore next -- list-slot registration requires id (SlotCore rejects an entry without one) */
									id: e.options.id ?? "",
									order: e.options.order ?? 0,
									label: (0, _deepseek_ai_dsh_client_ui_slots.resolveSlotLabel)(e.options.label) ?? ""
								})).sort((a, b) => a.order - b.order);
							}
							return rows;
						},
						subscribe: (listener) => {
							const offLedger = ctx.slots.subscribe("settings.section", listener);
							const offLocale = ctx.locale.subscribe(listener);
							return () => {
								offLedger();
								offLocale();
							};
						}
					},
					onboardingSteps: {
						getSnapshot: () => {
							const version = ctx.slots.getVersion("settings.onboarding");
							if (version !== onboardingVersion) {
								onboardingVersion = version;
								onboardingSteps = ctx.slots.entries("settings.onboarding").map((e) => ({
									/* v8 ignore next -- list-slot registration requires id */
									id: e.options.id ?? "",
									order: e.options.order ?? 0
								})).sort((a, b) => a.order - b.order);
							}
							return onboardingSteps;
						},
						subscribe: (listener) => ctx.slots.subscribe("settings.onboarding", listener)
					}
				}
			});
			ctx.slots.inject("sidebar.settings", () => {
				const shellHandle = createSettingsShellStore();
				const shellInstance = shellHandle.create();
				const shellStore = {
					...shellHandle,
					create: () => shellInstance
				};
				const navigation = createSettingsNavigation(shellInstance, (transition) => ctx.uiWorkspace.directoryAccess.getSnapshot().allowed && (transition === "close" || transition === "select" || ctx.layout.beginNavigation() !== null), (id) => ctx.slots.entries("settings.section").some((entry) => entry.options.id === id));
				const requestOpenSection = (id, target) => {
					if (id !== "characters") return navigation.requestOpenSection(id, target);
					let accepted = false;
					ctx.emit("settings/open-section", id, target, () => {
						accepted = true;
						shellInstance.actions.close();
					});
					return accepted;
				};
				let activePanel = ctx.layout.panelInfo.getSnapshot().activePanelId;
				const disposePanel = ctx.layout.panelInfo.subscribe(() => {
					const next = ctx.layout.panelInfo.getSnapshot().activePanelId;
					if (next !== activePanel) shellInstance.actions.close();
					activePanel = next;
				});
				let access = ctx.uiWorkspace.directoryAccess.getSnapshot();
				const disposeAccess = ctx.uiWorkspace.directoryAccess.subscribe(() => {
					const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
					if (next.generation !== access.generation || next.ownerKey !== access.ownerKey || !next.allowed) {
						ctx.layout.cancelNavigation();
						shellInstance.actions.close();
					}
					access = next;
				});
				const disposeOpenSection = ctx.on("settings/open-section", (id, target, onAccepted) => {
					const modal = document.querySelector("[data-shortcut-modal]:not([hidden])");
					if (modal && modal.getAttribute("data-shortcut-modal") !== "settings") return;
					if (navigation.requestOpenSection(id, target)) onAccepted?.();
				});
				const disposeCommand = ctx.shortcuts.register({
					id: "settings.open",
					label: () => t("shortcut.open"),
					aliases: ["settings", "preferences"],
					defaults: {
						"desktop:macos": {
							code: "Comma",
							modifiers: ["primary"]
						},
						"desktop:windows": {
							code: "Comma",
							modifiers: ["primary"]
						},
						"desktop:linux": {
							code: "Comma",
							modifiers: ["primary"]
						},
						"web:macos": {
							code: "Comma",
							modifiers: ["primary"]
						},
						"web:windows": {
							code: "Comma",
							modifiers: ["primary"]
						}
					},
					regions: [
						"page",
						"editable",
						"terminal"
					],
					modals: ["settings"],
					resolve: ({ modal }) => {
						if (modal !== null && modal !== "settings") return {
							status: "blocked",
							reason: "modal"
						};
						return {
							status: "handled",
							run: () => {
								if (modal === "settings") (0, _deepseek_ai_dsh_client_ui_primitives.closeTopModal)(document);
								else navigation.requestOpen();
							}
						};
					}
				});
				const disposeSlot = ctx.slots.register({
					name: "sidebar.settings",
					locale: NS,
					store: shellStore,
					children: {
						"settings.launcher": {
							kind: "single",
							scope: "root"
						},
						"settings.trigger": {
							kind: "single",
							scope: "root"
						},
						"settings.header": {
							kind: "single",
							scope: "root"
						},
						"settings.action": {
							kind: "list",
							scope: "root"
						},
						"settings.close": {
							kind: "single",
							scope: "root"
						},
						"settings.section": {
							kind: "list",
							scope: "root"
						},
						"settings.onboarding": {
							kind: "list",
							scope: "root"
						}
					},
					inject: () => shellInjected({
						...navigation,
						requestOpenSection
					})
				}, SettingsRoot);
				return () => {
					disposePanel();
					disposeOpenSection();
					disposeAccess();
					disposeCommand();
					disposeSlot();
				};
			});
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "archived-sessions",
				order: 40,
				label: () => t("archived.nav"),
				locale: NS,
				inject: () => ({
					unarchive: (id) => ctx.uiWorkspace.unarchiveSession(id),
					refreshMetadata: async () => {
						if (!ctx.uiWorkspace.directoryAccess.getSnapshot().allowed) throw new Error("Session access is unavailable");
						await ctx.sessions.refresh();
					}
				})
			}, ArchivedSessionsSection));
			ctx.slots.inject("settings.trigger", () => ctx.slots.register({
				name: "settings.trigger",
				locale: NS
			}, TriggerContent));
			ctx.slots.inject("settings.header", () => ctx.slots.register({
				name: "settings.header",
				locale: NS
			}, HeaderContent));
			if (documentInjected !== void 0) ctx.slots.inject("settings.action", () => ctx.slots.register({
				name: "settings.action",
				id: "open-document",
				order: 0,
				locale: NS,
				inject: documentInjected
			}, SettingsDocumentAction));
			ctx.slots.inject("settings.close", () => ctx.slots.register({
				name: "settings.close",
				locale: NS
			}, CloseLabel));
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "general",
				order: 0,
				label: () => t("general.nav"),
				locale: NS,
				children: { "settings.general.item": {
					kind: "list",
					scope: "root"
				} }
			}, GeneralSection));
		}
		//#endregion
		exports.SettingsDocumentStore = SettingsDocumentStore;
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map