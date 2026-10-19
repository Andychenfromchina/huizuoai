window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-client-ui-membership",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let _deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		let _deepseek_ai_dsh_client_ui_sidebar_client = require("@deepseek-ai/dsh-client-ui-sidebar/client");
		let react_dom = require("react-dom");
		//#region src/client/membership.ts
		/** Viewing state only. Authoritative identity and ledger data are not retained here. */
		function createMembershipViewStore() {
			return (0, _deepseek_ai_dsh_client_store.defineStore)({
				init: () => ({
					page: null,
					eventId: null,
					owner: null
				}),
				actions: {
					open: (draft, page, owner, eventId = null) => {
						draft.page = page;
						draft.owner = owner;
						draft.eventId = eventId;
					},
					close: (draft) => {
						draft.page = null;
						draft.owner = null;
						draft.eventId = null;
					}
				}
			});
		}
		//#endregion
		//#region src/client/MemberConnectionCheck.tsx
		/** Local read feedback only: never publish an identity or change a business task. */
		function MemberConnectionCheck({ useMembership, memberActions, t }) {
			const session = useMembership((s) => s);
			const owner = session.display.status === "authenticated" ? session.display.identity?.memberId ?? null : null;
			const revision = session.display.revision;
			const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange;
			const [state, setState] = (0, react.useState)({ kind: "idle" });
			const current = (0, react.useRef)({
				owner,
				revision,
				allowed,
				display: session.display
			});
			current.current = {
				owner,
				revision,
				allowed,
				display: session.display
			};
			const generation = (0, react.useRef)(0);
			const finishWait = (0, react.useRef)(null);
			const invalidate = () => {
				generation.current++;
				finishWait.current?.();
				finishWait.current = null;
			};
			(0, react.useEffect)(() => {
				invalidate();
				setState({ kind: "idle" });
				return invalidate;
			}, [session.display, allowed]);
			const check = async () => {
				if (!allowed || !owner || !memberActions.checkConnection || finishWait.current) return;
				const capturedDisplay = session.display;
				const ticket = ++generation.current;
				setState({ kind: "checking" });
				const result = await new Promise((resolve) => {
					const finish = (value) => {
						clearTimeout(timer);
						resolve(value);
					};
					const timer = setTimeout(() => finish(), 15e3);
					finishWait.current = () => finish();
					try {
						memberActions.checkConnection(owner, revision).then(finish, () => finish());
					} catch {
						finish();
					}
				});
				if (generation.current !== ticket || current.current.display !== capturedDisplay || current.current.owner !== owner || current.current.revision !== revision || !current.current.allowed) return;
				finishWait.current = null;
				if (!result?.ok) {
					const reason = result && result.error.code === "membership/rejected" ? result.error.details.reason : null;
					const failure = reason === "MEMBERSHIP_LOGIN_REQUIRED" ? "login" : reason === "MEMBERSHIP_READ_SESSION_CHANGED" || reason === "MEMBERSHIP_SESSION_CHANGED" ? "changed" : void 0;
					setState({
						kind: "failed",
						...failure ? { failure } : {}
					});
					return;
				}
				const value = result.value;
				const reasons = [
					"MEMBERSHIP_LOGIN_REQUIRED",
					"MEMBERSHIP_LOGIN_DENIED",
					"MEMBERSHIP_READ_FAILED",
					"MEMBERSHIP_READ_CONTRACT_INVALID",
					"MEMBERSHIP_READ_TIMEOUT"
				];
				if (!value || value.memberId !== owner || value.revision !== revision || !value.checks || ![
					"identity",
					"wallet",
					"accountState"
				].every((key) => {
					const item = value.checks[key];
					return item && (item.status === "failed" ? reasons.includes(item.reason) : (item.status === "verified" || item.status === "not_run") && item.reason === null);
				})) {
					setState({ kind: "failed" });
					return;
				}
				setState({
					kind: "done",
					result: result.value
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				"aria-label": t("member.connection.title"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: !allowed || !memberActions.checkConnection || state.kind === "checking",
						onClick: () => void check(),
						children: t("member.connection.check")
					}),
					state.kind === "checking" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						onClick: () => {
							invalidate();
							setState({ kind: "cancelled" });
						},
						children: t("member.connection.cancel")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.connection.hint") }),
					!allowed && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.connection.loginRequired")
					}),
					state.kind !== "idle" && state.kind !== "done" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t(`member.connection.${state.kind}`)
					}),
					state.kind === "failed" && state.failure && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t(`member.connection.${state.failure}`)
					}),
					state.kind === "done" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						"aria-label": t("member.connection.results"),
						children: [
							"identity",
							"wallet",
							"accountState"
						].map((key) => {
							const item = state.result.checks[key];
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [
								t(`member.connection.${key}`),
								"：",
								t(item.status === "failed" ? "member.connection.failedResult" : `member.connection.${item.status}`),
								item.reason && " · " + t(`member.connection.reason.${item.reason}`)
							] }, key);
						})
					})
				]
			});
		}
		//#endregion
		//#region src/client/MemberSessionPanel.tsx
		/** Password form state is local to the mounted form; submission clears it immediately. */
		/** Only the Host authenticates and validates account-state. */
		function MemberSessionPanel({ useMembership, memberActions, t }) {
			const session = useMembership((state) => state), owner = session.display.identity?.memberId ?? null;
			const [phone, setPhone] = (0, react.useState)(""), [password, setPassword] = (0, react.useState)("");
			const available = session.display.status === "signed_out" || session.display.status === "error", busy = !!session.busy || !!session.recovery || session.display.status === "verifying";
			const validPhone = /^1\d{10}$/.test(phone);
			(0, react.useEffect)(() => {
				setPassword("");
			}, [
				session.display.revision,
				session.display.status,
				owner
			]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-topup-panel",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.login") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberSessionStatus, {
						useMembership,
						memberActions,
						t
					}),
					!owner && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
						className: "member-password-form",
						onSubmit: (event) => {
							event.preventDefault();
							if (validPhone && password.length && !busy && available && memberActions.loginPassword) {
								const entered = password;
								setPassword("");
								memberActions.loginPassword(phone, entered, owner);
							}
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.existingPasswordLogin") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.phone"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "tel",
								inputMode: "numeric",
								autoComplete: "username",
								maxLength: 11,
								value: phone,
								disabled: !available || busy,
								onChange: (event) => {
									setPhone(event.target.value);
									setPassword("");
								}
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.password"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "password",
								autoComplete: "current-password",
								value: password,
								disabled: !available || busy,
								onChange: (event) => setPassword(event.target.value)
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "submit",
								className: "primary-button",
								disabled: !available || busy || !validPhone || !password.length || !memberActions.loginPassword,
								children: session.busy ? t("member.busy") : t("member.login")
							}),
							!memberActions.loginPassword && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								role: "status",
								children: t("member.error.MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.smsRecoveryUnavailable") })
						]
					}),
					owner && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: busy || !memberActions.logout,
						onClick: () => void memberActions.logout?.(owner),
						children: t("member.logout")
					})
				]
			});
		}
		/** Show only Host-confirmed reasons; general failures do not diagnose a remote network or service. */
		function MemberSessionStatus({ useMembership, memberActions, t }) {
			const session = useMembership((state) => state), display = session.display;
			const account = display.status === "authenticated" && display.identity ? display.account : void 0;
			const next = account?.nextAction;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberConnectionCheck, {
					useMembership,
					memberActions,
					t
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t(display.status === "signed_out" && display.reason ? `member.sessionReason.${display.reason}` : `member.session.${display.status}`)
				}),
				account && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(`member.state.${account.effectiveStatus}`) }), !account.canLogin && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.memberAccessRestricted") })] }),
				display.billingRefreshStatus === "refreshing" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t("member.billingRefresh.refreshing")
				}),
				display.billingRefreshStatus === "failed" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t("member.billingRefresh.failed")
				}),
				account?.accessCode === "MEMBERSHIP_NOT_ACTIVE" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.membershipInactive") }),
				(next === "top_up" || next === "contact_support" || next === "await_service" || next === "await_admin_key_binding") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(`member.nextAction.${next}`) }),
				session.error && session.error !== "MEMBERSHIP_LOGIN_CANCELLED" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "alert",
					children: t(`member.error.${session.error}`)
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLoginCancellation, {
					useMembership,
					memberActions,
					t
				}),
				session.logout && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t(`member.logout.${session.logout.remote}`)
				}),
				session.recovery && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t(`member.recovery.${session.recovery}`)
				}),
				(session.recovery || display.status === "error" || display.status === "unavailable") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					disabled: session.recovery === "checking" || session.recovery === "operation_checking" || session.recovery === "operation_unrecoverable" || !memberActions.recheck,
					onClick: () => void memberActions.recheck?.(),
					children: t(session.recovery === "operation_pending" || session.recovery === "operation_unconfirmed" || session.recovery === "operation_checking" ? "member.checkOperation" : "member.recheckIdentity")
				})
			] });
		}
		/** All login surfaces consume the same cancellation presentation; no ref enters React. */
		function MemberLoginCancellation({ useMembership, memberActions, t }) {
			const session = useMembership((state) => state);
			const cancelled = session.error === "MEMBERSHIP_LOGIN_CANCELLED";
			if (!session.loginPending && !cancelled) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
				session.loginPending && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					disabled: session.cancelBusy || session.cancelStatus === "requested" || session.cancelStatus === "settled" || !memberActions.cancelLogin,
					onClick: () => void memberActions.cancelLogin?.(),
					children: t(session.cancelStatus === "requesting" ? "member.cancel.requesting" : "member.cancel.action")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t("member.cancel.closeHint")
				})] }),
				cancelled && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t("member.error.MEMBERSHIP_LOGIN_CANCELLED")
				}),
				session.cancelStatus && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t(`member.cancel.${session.cancelStatus}`)
				}),
				session.loginPending && !memberActions.cancelLogin && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					role: "status",
					children: t("member.cancel.unsupported")
				}),
				(cancelled || session.cancelStatus === "requested") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.cancel.remoteHint") })
			] });
		}
		//#endregion
		//#region src/client/MemberUsageRecovery.tsx
		/** Explicit reporting feedback; unmount and identity changes discard both success and failure. */
		function MemberUsageRecovery({ useMembership, memberActions, t }) {
			const session = useMembership((value) => value), display = session.display;
			const owner = display.status === "authenticated" ? display.identity?.memberId : void 0;
			const allowed = !!owner && !session.busy && !session.recovery && !session.observedIdentityChange;
			const [feedback, setFeedback] = (0, react.useState)(null);
			const generation = (0, react.useRef)(0), locked = (0, react.useRef)(false);
			const current = (0, react.useRef)({
				display,
				allowed
			});
			current.current = {
				display,
				allowed
			};
			(0, react.useEffect)(() => {
				generation.current++;
				locked.current = false;
				setFeedback(null);
				return () => {
					generation.current++;
					locked.current = false;
				};
			}, [display, allowed]);
			const recover = async () => {
				if (!allowed || !owner || !memberActions.recoverUsage || locked.current || session.usageRecoveryPending) return;
				const ticket = ++generation.current;
				locked.current = true;
				setFeedback({
					display,
					kind: "waiting"
				});
				let kind;
				try {
					kind = await memberActions.recoverUsage(owner, display.revision);
				} catch {
					kind = "failed";
				}
				if (ticket !== generation.current || current.current.display !== display || !current.current.allowed) return;
				locked.current = false;
				setFeedback(kind === "stale" ? null : {
					display,
					kind
				});
			};
			const kind = feedback?.display === display && allowed ? feedback.kind : null;
			const pending = session.usageRecoveryPending || kind === "waiting";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				"aria-label": t("member.usageRecovery.action"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: !allowed || !memberActions.recoverUsage || pending,
						onClick: () => void recover(),
						children: t("member.usageRecovery.action")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.usageRecovery.hint") }),
					!allowed && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.usageRecovery.loginRequired")
					}),
					!memberActions.recoverUsage && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE")
					}),
					kind === "timeout" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.usageRecovery.timeout")
					}) : pending ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.usageRecovery.pending")
					}) : kind === "attempted" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.usageRecovery.attempted")
					}) : kind === "unavailable" || kind === "failed" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						children: t(kind === "unavailable" ? "member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE" : "member.error.MEMBERSHIP_USAGE_RECOVERY_FAILED")
					}) : null
				]
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/HUIZUO-LOGIN-FIX-20261013-NJGvQp/core/packages/client/ui-membership/src/client/MemberSurface.module.css.mjs
		const css$2 = ".kXsZMq_brand{color:var(--dsw-alias-link);font-weight:650}.kXsZMq_surface{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);background:var(--dsw-alias-bg-module-platform);min-width:0;color:var(--dsw-alias-label-primary);flex:1;padding:0 28px 32px;font-size:14px;line-height:1.6;overflow:auto}.kXsZMq_surface *{box-sizing:border-box}.kXsZMq_surface h2{margin:0;font-size:17px;font-weight:600}.kXsZMq_surface h3{margin:22px 0 8px;font-size:15px}.kXsZMq_surface p{margin:8px 0}.kXsZMq_surface button,.kXsZMq_surface input,.kXsZMq_surface select{font:inherit;color:inherit}.kXsZMq_surface button{background:var(--dsw-alias-bg-base);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);cursor:pointer;padding:8px 12px}.kXsZMq_surface button:disabled{opacity:.55;cursor:not-allowed}.kXsZMq_surface button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.kXsZMq_surface :is(button,input,select):focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.kXsZMq_surface input,.kXsZMq_surface select{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-base);width:100%;min-width:0;padding:9px}.kXsZMq_surface label{gap:7px;display:grid}.kXsZMq_surface small,.kXsZMq_surface .field-hint,.kXsZMq_surface .muted{color:var(--dsw-alias-label-tertiary);font-size:12px}.kXsZMq_surface .link-button{color:var(--dsw-alias-link);white-space:nowrap;background:0 0;border:0;padding:0}.kXsZMq_surface .primary-button{background:var(--dsw-alias-button-info-fill);color:var(--dsw-alias-label-primary-inverted);border-color:#0000}.kXsZMq_surface .member-tabs{border-bottom:.5px solid var(--dsw-alias-border-l2);justify-content:space-between;align-items:center;gap:12px;min-height:82px;margin-bottom:24px;display:flex}.kXsZMq_surface .member-tabs nav{gap:8px;display:flex}.kXsZMq_surface .member-tabs nav button{background:0 0;border:0;border-bottom:2px solid #0000;border-radius:0;padding:23px 15px}.kXsZMq_surface .member-tabs [aria-current=page]{color:var(--dsw-alias-link);border-bottom-color:var(--dsw-alias-link)}.kXsZMq_surface .member-welcome{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);align-items:center;gap:18px;margin-bottom:22px;padding:22px 25px;display:flex}.kXsZMq_surface .member-welcome>.link-button{margin-left:auto}.kXsZMq_surface .member-welcome p{margin:0 0 8px;font-size:18px}.kXsZMq_surface .member-avatar{color:var(--dsw-alias-label-tertiary);background:var(--dsw-alias-bg-module-platform);corner-shape:round;border-radius:50%;flex-shrink:0;place-items:center;width:62px;height:62px;display:grid}.kXsZMq_surface .member-state-line{flex-wrap:wrap;align-items:center;gap:12px;display:flex}.kXsZMq_surface .member-state-line>span{color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-module-platform);border-radius:4px;padding:2px 8px;font-size:12px}.kXsZMq_surface .member-overview-columns{grid-template-columns:minmax(0,1fr) 320px;gap:22px;display:grid}.kXsZMq_surface .member-overview-primary,.kXsZMq_surface .member-overview-secondary{align-content:start;gap:22px;min-width:0;display:grid}.kXsZMq_surface .member-wallet-tiles{grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;display:grid}.kXsZMq_surface .member-wallet-tiles>div{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);flex-direction:column;align-items:flex-start;padding:18px 15px;display:flex}.kXsZMq_surface .member-wallet-tiles strong{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l1);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l1);font-variant-numeric:tabular-nums;white-space:nowrap;max-width:100%;margin:16px 0 10px;font-size:clamp(14px,1.3vw,22px);line-height:1.25;overflow-x:auto}.kXsZMq_surface .member-wallet-tiles small{flex:1}.kXsZMq_surface .member-wallet-tiles .member-wallet-available{background:color-mix(in srgb,var(--dsw-alias-link) 8%,var(--dsw-alias-bg-base));border-color:color-mix(in srgb,var(--dsw-alias-link) 25%,var(--dsw-alias-bg-base))}.kXsZMq_surface .member-wallet-available strong{color:var(--dsw-alias-link)}.kXsZMq_surface .member-wallet-available button{border-color:var(--dsw-alias-link);color:var(--dsw-alias-link);background:0 0;margin-top:14px;padding:5px 15px}.kXsZMq_surface .member-recent-card,.kXsZMq_surface .member-fee-note,.kXsZMq_surface .member-recharge-card,.kXsZMq_surface .member-messages,.kXsZMq_surface .member-ledger-panel,.kXsZMq_surface .member-topup-panel{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-base);min-width:0;padding:22px}.kXsZMq_surface .section-head{justify-content:space-between;align-items:center;gap:12px;margin-bottom:18px;display:flex}.kXsZMq_surface .member-ledger-table{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l1);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l1);overflow-x:auto}.kXsZMq_surface table{border-collapse:collapse;text-align:left;width:100%;font-size:12px}.kXsZMq_surface th{color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-weight:400}.kXsZMq_surface td,.kXsZMq_surface th{border-bottom:.5px solid var(--dsw-alias-border-l2);padding:14px 7px}.kXsZMq_surface td{font-variant-numeric:tabular-nums}.kXsZMq_surface td button{color:var(--dsw-alias-link);text-align:left;border:0;padding:0}.kXsZMq_surface .empty-state{color:var(--dsw-alias-label-tertiary);padding:24px 0;font-size:13px}.kXsZMq_surface .member-fee-note>p{color:var(--dsw-alias-label-secondary)}.kXsZMq_surface .member-reconciliation-grid{color:var(--dsw-alias-label-tertiary);grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin-top:20px;font-size:12px;display:grid}.kXsZMq_surface .member-reconciliation-grid strong{color:var(--dsw-alias-label-primary);margin-top:9px;font-size:16px;display:block}.kXsZMq_surface .member-recharge-card form{gap:16px;margin-top:20px;display:grid}.kXsZMq_surface .member-amounts{grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;display:grid}.kXsZMq_surface .member-amounts [aria-pressed=true]{color:var(--dsw-alias-link);border-color:var(--dsw-alias-link);background:color-mix(in srgb,var(--dsw-alias-link) 6%,var(--dsw-alias-bg-base))}.kXsZMq_surface .member-payment-method{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-sm);flex-wrap:wrap;align-items:center;gap:9px;padding:12px 9px;display:flex}.kXsZMq_surface .member-payment-method input{width:auto;accent-color:var(--dsw-alias-link)}.kXsZMq_surface .member-payment-method span{color:var(--dsw-alias-label-tertiary);font-size:11px}.kXsZMq_surface .member-messages>div:not(.section-head){border-bottom:.5px solid var(--dsw-alias-border-l2);gap:8px;padding:14px 0;display:grid}.kXsZMq_surface .member-messages .link-button{text-align:left}.kXsZMq_surface .member-topup-layout{grid-template-columns:minmax(260px,380px) minmax(0,1fr);align-items:start;gap:22px;display:grid}.kXsZMq_surface .member-ledger-filters{grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin:20px 0;display:grid}.kXsZMq_surface .quiet-button{margin-top:20px}.kXsZMq_surface .member-account-details>div{border-bottom:.5px solid var(--dsw-alias-border-l2);grid-template-columns:140px minmax(0,1fr);column-gap:16px;padding:13px 0;display:grid}.kXsZMq_surface dd{overflow-wrap:anywhere;margin:0}.kXsZMq_surface dt{color:var(--dsw-alias-label-tertiary)}.kXsZMq_surface hr{border:0;border-top:.5px solid var(--dsw-alias-border-l2);margin:24px 0}.kXsZMq_surface .member-password-form{gap:16px;max-width:420px;display:grid}@media (width<=1250px){.kXsZMq_surface .member-wallet-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}@media (width<=1000px){.kXsZMq_surface .member-overview-columns{grid-template-columns:1fr}.kXsZMq_surface .member-overview-secondary{grid-template-columns:1fr 1fr}}@media (width<=700px){.kXsZMq_surface{padding:0 14px 24px}.kXsZMq_surface .member-tabs{flex-wrap:wrap;gap:4px;padding-bottom:12px}.kXsZMq_surface .member-tabs nav{justify-content:space-between;gap:0;width:100%}.kXsZMq_surface .member-tabs nav button{padding:18px 8px}.kXsZMq_surface .member-welcome{flex-wrap:wrap;padding:18px}.kXsZMq_surface .member-welcome>.link-button{margin-left:0}.kXsZMq_surface .member-overview-secondary,.kXsZMq_surface .member-topup-layout{grid-template-columns:1fr}.kXsZMq_surface .member-ledger-filters,.kXsZMq_surface .member-reconciliation-grid{grid-template-columns:1fr 1fr}.kXsZMq_surface .member-recent-card,.kXsZMq_surface .member-ledger-panel{padding:16px}}.kXsZMq_surface .member-amounts button{padding:9px 3px;font-size:12px}.kXsZMq_surface .member-ledger-table td small,.kXsZMq_surface .member-messages article>small{margin-top:4px;display:block}";
		const tagId$2 = "@deepseek-ai/dsh-client-ui-membership/MemberSurface.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-membership";
			tag.dataset.pluginCss = tagId$2;
			tag.textContent = css$2;
			document.head.appendChild(tag);
		}
		var MemberSurface_module_css_default = {
			"brand": "kXsZMq_brand",
			"surface": "kXsZMq_surface"
		};
		//#endregion
		//#region src/client/MemberLedgerRead.tsx
		/** Native read-only ledger, detail and notification views over generated safe DTOs. */
		const types = [
			"all",
			"topup",
			"manual_topup",
			"realtime_debit",
			"freeze",
			"freeze_release",
			"official_reconciliation_charge",
			"official_reconciliation_refund",
			"refund",
			"void",
			"other"
		];
		const time = (value) => value === null ? "—" : new Intl.DateTimeFormat("zh-CN", {
			timeZone: "Asia/Shanghai",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false
		}).format(new Date(value));
		function money(value, t) {
			return value === null ? t("member.unknown") : `¥${value}`;
		}
		function ReadState({ state, t }) {
			if (state.status === "loading") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				role: "status",
				children: t("member.readLoading")
			});
			if (state.status === "error") return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
				role: "alert",
				children: [t(state.error ? `member.error.${state.error}` : "member.error.MEMBERSHIP_READ_FAILED"), state.localFailure && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("br", {}), t(`member.readFailure.${state.localFailure}`)] })]
			});
			if (state.status === "unavailable") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
				className: "empty-state",
				children: t("member.readUnavailable")
			});
			return null;
		}
		/** Money movement and usage charge are deliberately separate columns. */
		function LedgerRows({ state, onSelect, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ReadState, {
				state,
				t
			}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "member-ledger-table",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("table", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("tr", { children: [
					"taskService",
					"beijingTime",
					"movement",
					"charge",
					"status"
				].map((key) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t(`member.${key}`) }, key)) }) }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tbody", { children: [state.items.map((item, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tr", { children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("td", { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							onClick: () => onSelect(item.id),
							children: item.description
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t(`member.ledgerType.${item.type}`) }),
						item.associationStatus === "conflict" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.associationConflict") })
					] }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: time(item.occurredAt) }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("td", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: money(item.amountCny, t) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t(`member.direction.${item.direction}`) })] }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: item.settlementStatus === "finalized" ? money(item.chargedCny, t) : t(`member.settlement.${item.settlementStatus}`) }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: t(item.status === "completed" ? "member.entryCompleted" : "member.entryPending") })
				] }, `${item.id}:${index}`)), state.status === "ready" && state.items.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("tr", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", {
					colSpan: 5,
					className: "empty-state",
					children: t("member.noRecords")
				}) })] })] })
			})] });
		}
		/** Apply filters as one query; subsequent pages use the server's normalized filters. */
		function MemberLedgerRead({ state, actions, t }) {
			const [filters, setFilters] = (0, react.useState)({});
			(0, react.useEffect)(() => {
				if (state.filters) setFilters(state.filters);
			}, [state.filters]);
			const loading = state.status === "loading" || state.loadingMore, disabled = state.status === "unavailable";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-ledger-panel",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "section-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.balanceDetails") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "muted",
							children: t("member.ledgerRange")
						})] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							disabled: disabled || loading,
							type: "button",
							onClick: () => void actions.loadLedger(),
							children: t("member.readRefresh")
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
						className: "member-ledger-filters",
						onSubmit: (event) => {
							event.preventDefault();
							actions.loadLedger(filters);
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.startDate"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "date",
								disabled: disabled || loading,
								value: filters.from ?? "",
								onChange: (event) => setFilters((current) => {
									const next = { ...current };
									if (event.target.value) next.from = event.target.value;
									else delete next.from;
									return next;
								})
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.endDate"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "date",
								disabled: disabled || loading,
								value: filters.to ?? "",
								onChange: (event) => setFilters((current) => {
									const next = { ...current };
									if (event.target.value) next.to = event.target.value;
									else delete next.to;
									return next;
								})
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.type"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
								disabled: disabled || loading,
								value: filters.type ?? "all",
								onChange: (event) => setFilters({
									...filters,
									type: event.target.value
								}),
								children: types.map((type) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: type,
									children: t(`member.ledgerType.${type}`)
								}, type))
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.status"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								disabled: disabled || loading,
								value: filters.status ?? "all",
								onChange: (event) => setFilters({
									...filters,
									status: event.target.value
								}),
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "all",
										children: t("member.allStatus")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "completed",
										children: t("member.entryCompleted")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "pending",
										children: t("member.entryPending")
									})
								]
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "submit",
								disabled: disabled || loading,
								children: t("member.applyFilters")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerRows, {
						state,
						onSelect: (id) => void actions.selectDetail(id),
						t
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: disabled || loading || !state.hasMore || !state.nextCursor,
						onClick: () => void actions.nextPage(),
						children: state.loadingMore ? t("member.readLoading") : t("member.loadMore")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "field-hint",
						children: t("member.pageSnapshotNote")
					})
				]
			});
		}
		function Fields({ rows, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dl", {
				className: "member-account-details",
				children: rows.map(([label, value]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: label }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", {
					style: { overflowWrap: "anywhere" },
					children: value === null || value === void 0 ? t("member.unknown") : value
				})] }, label))
			});
		}
		/** Render original evidence fields without calculating a fee or replacing provenance. */
		function MemberLedgerDetailRead({ state, actions, t }) {
			if (!state.id) return null;
			const d = state.value, r = d?.request, u = d?.usage, p = d?.pricing, c = d?.reconciliation;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-recent-card",
				"aria-label": t("member.ledgerDetail"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "section-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.ledgerDetail") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							onClick: () => actions.closeDetail(),
							children: t("member.closeDetail")
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ReadState, {
						state,
						t
					}),
					state.status === "error" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						onClick: () => void actions.selectDetail(state.id),
						children: t("member.detailRetry")
					}),
					d && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.reference"), d.item.id],
								[t("member.description"), d.item.description],
								[t("member.movement"), money(d.item.amountCny, t)],
								[t("member.charge"), d.item.settlementStatus === "finalized" ? money(d.item.chargedCny, t) : t(`member.settlement.${d.item.settlementStatus}`)],
								[t("member.afterBalance"), money(d.item.balanceAfterCny, t)],
								[t("member.referenceNo"), d.item.referenceNo],
								[t("member.association"), t(`member.association.${d.item.associationStatus}`)]
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.requestEvidence") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.authorizationId"), r?.authorizationId ?? d.item.authorizationId],
								[t("member.authorizationRequestId"), r?.requestId],
								[t("member.parentTask"), t("member.notRecorded")],
								[t("member.model"), r?.model],
								[t("member.provider"), r?.provider],
								[t("member.usageAuthority"), r?.usageAuthority],
								[t("member.status"), r?.status],
								[t("member.createdAt"), r ? time(r.createdAt) : null],
								[t("member.sendingAt"), r ? time(r.sendingAt) : null],
								[t("member.usageReceivedAt"), r ? time(r.usageReceivedAt) : null],
								[t("member.settledAt"), r ? time(r.settledAt) : null],
								[t("member.expiresAt"), r ? time(r.expiresAt) : null]
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.usageEvidence") }),
						!u ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(d.usageUnavailableReason === "invalid_receipt" ? "member.invalidReceipt" : "member.notRecorded") }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.source"), u.source === "usage_event" || u.source === "trusted_receipt" ? t(`member.usageSource.${u.source}`) : u.source],
								[t("member.usageEventId"), u.eventId],
								[t("member.usageRequestId"), u.requestId],
								[t("member.promptTokens"), u.counters.prompt_tokens],
								[t("member.completionTokens"), u.counters.completion_tokens],
								[t("member.cacheHitTokens"), u.counters.prompt_cache_hit_tokens],
								[t("member.cacheMissTokens"), u.counters.prompt_cache_miss_tokens],
								[t("member.beijingTime"), time(u.occurredAt)],
								[t("member.status"), t(`member.settlement.${u.settlementStatus}`)],
								[t("member.reason"), u.reason]
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.storedPricing") }),
						!p ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(d.item.associationStatus === "conflict" ? "member.associationConflict" : "member.notRecorded") }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.pricingProvenance") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.pricingVersion"), p.pricingVersion],
								[t("member.multiplier"), p.multiplier],
								[t("member.currency"), p.currency],
								[t("member.unit"), p.unit],
								[t("member.snapshotHash"), p.snapshotHash],
								[t("member.beijingTime"), time(p.pricingAt)],
								[t("member.inputHitRate"), p.rates.inputCacheHitNanoyuanPerMillion],
								[t("member.inputMissRate"), p.rates.inputCacheMissNanoyuanPerMillion],
								[t("member.outputRate"), p.rates.outputNanoyuanPerMillion]
							]
						})] }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.reconciliation") }),
						!c ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.notRecorded") }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.cumulativeReconciliation") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.reference"), c.id],
								[t("member.usageDate"), c.usageDate],
								[t("member.status"), c.currentStatus]
							]
						})] })
					] })
				]
			});
		}
		/** Current server notifications only, without history/ack or fabricated ledger navigation. */
		function MemberNotifications({ state, actions, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-messages",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "section-head",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.messages") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							disabled: state.status === "loading" || state.status === "unavailable",
							onClick: () => void actions.loadNotifications(),
							children: t("member.readRefresh")
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "field-hint",
						children: t("member.openNotificationsNote")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ReadState, {
						state,
						t
					}),
					state.status === "ready" && state.value?.notifications.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "empty-state",
						children: t("member.noMessages")
					}),
					state.value?.notifications.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: item.payload.message }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: time(item.createdAt) }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(Fields, {
							t,
							rows: [
								[t("member.reason"), item.payload.reason],
								[t("member.model"), item.payload.model],
								[t("member.availableAtStop"), item.payload.availableCnyAtStop === void 0 ? null : money(item.payload.availableCnyAtStop, t)],
								[t("member.requiredAmount"), item.payload.requiredCny === void 0 ? null : money(item.payload.requiredCny, t)],
								[t("member.availableAtRequest"), item.payload.availableCnyAtRequest === void 0 ? null : money(item.payload.availableCnyAtRequest, t)]
							]
						})
					] }, item.id))
				]
			});
		}
		//#endregion
		//#region src/client/MemberTurnRead.tsx
		/** Every original ledger row remains separately selectable by its real ID. */
		function MemberTurnRead({ state, actions, t }) {
			const ledger = state.ledger;
			const debitCount = ledger.items.filter((item) => item.type === "realtime_debit" || item.type === "official_reconciliation_charge").length;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-ledger-panel",
				"aria-label": t("member.turnRequests"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "section-head",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.turnRequests") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								disabled: state.status === "loading" || state.status === "unavailable",
								onClick: () => void actions.refreshTurn(),
								children: t("member.readRefresh")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								onClick: () => actions.closeTurn(),
								children: t("member.allLedger")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "field-hint",
						children: t(state.coverage === "known_main_compaction_auto_review_one_shot_and_web_search_requests_only" ? "member.turnCoverageWithWebSearch" : state.coverage === "known_main_compaction_auto_review_and_one_shot_requests_only" ? "member.turnCoverageWithOneShot" : "member.turnCoverage")
					}),
					state.status === "loading" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t("member.readLoading")
					}),
					state.status === "error" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						children: t(state.error ? `member.error.${state.error}` : "member.error.MEMBERSHIP_READ_FAILED")
					}),
					state.status === "ready" && state.attempts.length === 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.noLinkedRequests") }),
					state.status === "ready" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", { children: state.attempts.map((attempt) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						"aria-pressed": state.requestId === attempt.requestId,
						onClick: () => void actions.loadTurnRequest(attempt.requestId),
						children: [
							t(`member.callKind.${attempt.callKind}`),
							" · ",
							t("member.viewRequestLedger"),
							" · ",
							attempt.requestId
						]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: attempt.directUsage?.receipt ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						t("member.directUsage.finalized"),
						" · ¥",
						attempt.directUsage.receipt.chargedCny
					] }) : t(attempt.directUsage?.lifecycle === "usage_received" ? "member.directUsage.received" : attempt.directUsage?.lifecycle === "sending" ? "member.directUsage.sending" : "member.directUsage.unknown") })] }, attempt.requestId)) }),
					state.requestId && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.requestRowsNote") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerRows, {
							state: ledger,
							onSelect: (id) => void actions.selectDetail(id),
							t
						}),
						ledger.status === "ready" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(ledger.hasMore ? "member.requestRowsPartial" : debitCount === 0 ? "member.requestDebitMissing" : debitCount > 1 ? "member.requestDebitAmbiguous" : "member.requestRowsCurrent") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							disabled: ledger.status === "loading" || ledger.loadingMore || !ledger.hasMore || !ledger.nextCursor,
							onClick: () => void actions.nextTurnPage(),
							children: ledger.loadingMore ? t("member.readLoading") : t("member.loadMore")
						})
					] })
				]
			});
		}
		//#endregion
		//#region src/client/MemberSurface.tsx
		/** Portal r2 member page structure adapted to native main slots and locale-owned copy. */
		const pages = [
			"overview",
			"ledger",
			"topup",
			"account",
			"help"
		];
		function amount(value) {
			return value === null || value === void 0 ? "—" : `¥${value}`;
		}
		/** Shared approved logo for the sidebar fallback and all membership entry states. */
		function MemberBrandMark({ size }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_sidebar_client.HuizuoLogo, { size });
		}
		/** Brand copy in the existing sidebar seat. @param props - Localized copy. @returns Brand name. */
		function MemberBrandName({ t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: MemberSurface_module_css_default.brand,
				children: t("member.brand")
			});
		}
		/** Keep account-scoped form and selection state isolated. @param props - Safe display and view inputs. @returns Main surface. */
		function MemberSurface(props) {
			const session = props.useMembership((state) => state);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberPages, {
				...props,
				display: session.display
			}, session.display.identity?.memberId ?? "unavailable");
		}
		function MemberPages({ display, useStore, actions, closePanel, t, useMembership, memberActions, useMemberReads, readActions }) {
			const view = useStore((state) => state);
			const owner = display.identity?.memberId ?? null;
			const page = view.owner === owner ? view.page ?? "overview" : "overview";
			const nav = (0, react.useRef)(null);
			const reads = useMemberReads((state) => state);
			const session = useMembership((state) => state);
			(0, react.useEffect)(() => {
				readActions.enter(page, view.eventId);
			}, [
				page,
				view.eventId,
				reads.turn.query,
				session.display.revision,
				session.display.status,
				readActions
			]);
			(0, react.useLayoutEffect)(() => {
				nav.current?.querySelector("button")?.focus();
			}, []);
			(0, react.useLayoutEffect)(() => {
				if (view.owner !== owner) closePanel();
			}, [
				view.owner,
				owner,
				closePanel
			]);
			const navigate = (next) => {
				readActions.closeTurn();
				readActions.closeDetail();
				actions.open(next, owner);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: MemberSurface_module_css_default.surface,
				"aria-label": t("member.center"),
				onKeyDown: (event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						if (reads.detail.id) readActions.closeDetail();
						else closePanel();
					}
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "member-tabs",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("nav", {
							ref: nav,
							"aria-label": t("member.navigation"),
							children: pages.map((id) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								"aria-current": page === id ? "page" : void 0,
								onClick: () => navigate(id),
								children: t(`member.${id}`)
							}, id))
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							className: "link-button",
							type: "button",
							onClick: closePanel,
							children: t("member.back")
						})]
					}),
					page !== "account" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberSessionStatus, {
						useMembership,
						memberActions,
						t
					}), session.display.status === "signed_out" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "link-button",
						onClick: () => navigate("account"),
						children: t("member.login")
					})] }),
					page === "overview" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberOverview, {
						display,
						navigate,
						reads,
						readActions,
						t
					}),
					page === "ledger" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberUsageRecovery, {
						useMembership,
						memberActions,
						t
					}),
					page === "ledger" && (reads.turn.query ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberTurnRead, {
						state: reads.turn,
						actions: readActions,
						t
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLedgerRead, {
						state: reads.ledger,
						actions: readActions,
						t
					})),
					page === "topup" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "member-topup-layout",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberRechargeForm, {
							display,
							t
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
							className: "member-recent-card",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "section-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.topupHistory") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										disabled: true,
										type: "button",
										children: t("member.refreshOrders")
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.orders") }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "empty-state",
									children: t("member.orderUnavailable")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.manualHistory") }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "empty-state",
									children: t("member.orderUnavailable")
								})
							]
						})]
					}),
					page === "account" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberSessionPanel, {
						useMembership,
						memberActions,
						t
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberAccountPage, {
						display,
						t
					})] }),
					page === "help" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberHelpPage, { t }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLedgerDetailRead, {
						state: reads.detail,
						actions: readActions,
						t
					})
				]
			});
		}
		function MemberOverview({ display, navigate, reads, readActions, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-welcome",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "member-avatar",
						"aria-hidden": "true",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
							width: "42",
							height: "42",
							viewBox: "0 0 32 32",
							fill: "currentColor",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
								cx: "16",
								cy: "10",
								r: "6"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M5 29v-3a11 11 0 0 1 22 0v3Z" })]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: display.identity?.maskedPhone ?? t("member.memberAccount") }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "member-state-line",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t(display.account ? `member.state.${display.account.effectiveStatus}` : "member.statusUnknown") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.billingPlanUnknown") })]
					})] }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "link-button",
						onClick: () => navigate("help"),
						children: t("member.billingRules")
					})
				]
			}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "member-overview-columns",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "member-overview-primary",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
							className: "member-wallet-tiles",
							"aria-label": t("member.walletOverview"),
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "member-wallet-available",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.available") }),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: amount(display.identity ? display.availableCny : null) }),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.availableNote") }),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											onClick: () => navigate("topup"),
											children: t("member.goTopup")
										})
									]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.reserved") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: amount(display.account?.reservedCny) }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.reservedNote") })
								] }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.monthSettled") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: amount(null) }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.monthNote") })
								] }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.pendingFee") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("member.pendingUnknown") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.pendingNote") })
								] })
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
							className: "member-recent-card",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "section-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.recentLedger") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "link-button",
										onClick: () => navigate("ledger"),
										children: t("member.allLedger")
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerRows, {
									state: reads.recent,
									onSelect: (id) => void readActions.selectDetail(id),
									t
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									className: "field-hint",
									children: t("member.reserveWarning")
								})
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
							className: "member-fee-note",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "section-head",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.feeNote") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "link-button",
										onClick: () => navigate("help"),
										children: t("member.more")
									})]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.feeExplanation") }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "member-reconciliation-grid",
									children: [
										"todayDebit",
										"monthTopup",
										"reconciliation",
										"adjustment"
									].map((key) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [t(`member.${key}`), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: "—" })] }, key))
								})
							]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
					className: "member-overview-secondary",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberRechargeForm, {
						display,
						t
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberNotifications, {
						state: reads.notifications,
						actions: readActions,
						t
					})]
				})]
			})] });
		}
		function MemberRechargeForm({ display, t }) {
			const account = display.identity ? display.account : void 0;
			const reason = account && !account.canTopup ? account.topupReason : null;
			const [amountCny, setAmount] = (0, react.useState)("100");
			const [custom, setCustom] = (0, react.useState)(false);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-recharge-card",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.accountTopup") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
						onSubmit: (event) => event.preventDefault(),
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: t("member.topupAmount") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "member-amounts",
								children: [[
									"50",
									"100",
									"300"
								].map((value) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									type: "button",
									"aria-pressed": !custom && amountCny === value,
									onClick: () => {
										setCustom(false);
										setAmount(value);
									},
									children: ["¥", value]
								}, value)), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									"aria-pressed": custom,
									onClick: () => setCustom(true),
									children: t("member.custom")
								})]
							}),
							custom && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("member.customAmount"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								inputMode: "decimal",
								value: amountCny,
								onChange: (event) => setAmount(event.target.value)
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", { children: t("member.paymentMethod") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "member-payment-method",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "radio",
										checked: true,
										readOnly: true,
										"aria-label": t("member.alipay")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("member.alipay") }),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.officialPayment") })
								]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "submit",
								className: "primary-button",
								disabled: true,
								children: [
									t("member.pay"),
									" ",
									amount(amountCny)
								]
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "field-hint",
						children: t("member.paymentUnavailable")
					}),
					!account && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.topupEligibilityUnknown") }),
					account && !account.canTopup && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(reason === "ACCOUNT_RESTRICTED" || reason === "SERVICE_NOT_READY" || reason === "PAYMENT_NOT_ENABLED" ? `member.topupReason.${reason}` : "member.topupNotAllowed") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("small", { children: t("member.paymentNote") })
				]
			});
		}
		function MemberAccountPage({ display, t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-topup-panel",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.accountInfo") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dl", {
						className: "member-account-details",
						children: [
							["memberId", display.identity?.memberId || null],
							["phone", display.identity?.maskedPhone],
							["registered", null],
							["terms", null],
							["privacy", null],
							["device", null]
						].map(([key, value]) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: t(`member.${key}`) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: value ?? t("member.unavailable") })] }, key))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("hr", {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t("member.changePassword") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.passwordNote") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
						className: "member-password-form",
						onSubmit: (event) => event.preventDefault(),
						children: [[
							"currentPassword",
							"newPassword",
							"confirmPassword"
						].map((key) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t(`member.${key}`), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							type: "password",
							autoComplete: key === "currentPassword" ? "current-password" : "new-password",
							disabled: true
						})] }, key)), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "submit",
							className: "primary-button",
							disabled: true,
							children: t("member.savePassword")
						})]
					})
				]
			});
		}
		function MemberHelpPage({ t }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "member-topup-panel",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.helpTitle") }),
					[
						"authorization",
						"usage",
						"reconciliationHelp",
						"lowBalance",
						"serviceAccess",
						"support"
					].map((key) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: t(`member.${key}`) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t(`member.${key}Text`) })] }, key)),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "quiet-button",
						disabled: true,
						children: t("member.copyReference")
					})
				]
			});
		}
		//#endregion
		//#region ../../util/crypto/src/index.ts
		/**
		* Random v4 UUID, minted from `crypto.getRandomValues`.
		* @returns the UUID string.
		*/
		function randomUUID() {
			const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
			const hex = Array.from(bytes, (byte, index) => {
				return (index === 6 ? byte & 15 | 64 : index === 8 ? byte & 63 | 128 : byte).toString(16).padStart(2, "0");
			}).join("");
			return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
		}
		//#endregion
		//#region src/client/session-display.ts
		const DISPLAY_WAIT_MS = 15e3;
		const operationFailures = [
			"MEMBERSHIP_LOGIN_CANCELLED",
			"MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE",
			"MEMBERSHIP_CREDENTIALS_UNAVAILABLE",
			"MEMBERSHIP_SESSION_CHANGED",
			"MEMBERSHIP_PHONE_INVALID",
			"MEMBERSHIP_LOGIN_INPUT_INVALID",
			"MEMBERSHIP_SMS_UNAVAILABLE",
			"MEMBERSHIP_SESSION_UNAVAILABLE",
			"MEMBERSHIP_LOGIN_CREDENTIALS_INVALID",
			"MEMBERSHIP_PASSWORD_SETUP_REQUIRED",
			"MEMBERSHIP_LOGIN_DENIED",
			"MEMBERSHIP_LOGOUT_UNCONFIRMED",
			"MEMBERSHIP_SESSION_EXPIRED",
			"MEMBERSHIP_CREDENTIAL_INVALID"
		];
		function identityScope(display) {
			return display.notificationVersion === 1 && typeof display.identityScope === "string" && /^[0-9a-f]{64}$/.test(display.identityScope) ? display.identityScope : void 0;
		}
		function notification(value, revision) {
			if (!value || typeof value !== "object" || Array.isArray(value)) return;
			const v = value;
			if (Object.keys(v).length === 4 && Object.keys(v).every((key) => [
				"revision",
				"notificationVersion",
				"identityScope",
				"status"
			].includes(key)) && v.revision === revision && Number.isSafeInteger(revision) && revision >= 0 && v.notificationVersion === 1 && typeof v.identityScope === "string" && /^[0-9a-f]{64}$/.test(v.identityScope) && [
				"unavailable",
				"verifying",
				"signed_out",
				"error",
				"authenticated"
			].includes(v.status)) return v;
		}
		function empty(status = "unavailable", revision = 0) {
			return {
				schemaVersion: 1,
				revision,
				status,
				identity: null,
				availableCny: null
			};
		}
		/** Qualification is current Host evidence, never inferred from an error or a diagnostic file. */
		function priorLogoutRecoveryScope(view) {
			const display = view.display, scope = display.operationScope;
			return !view.recovery && !view.busy && !view.loginPending && !view.observedIdentityChange && display.status === "signed_out" && display.identity === null && display.priorLogoutRecoveryAvailable === true && typeof scope === "string" && scope.length > 0 && scope.length <= 200 ? scope : void 0;
		}
		/** A single mirror shared by account and main slots, guarded by connection epoch and Host revision. */
		var MembershipSessionDisplay = class {
			ctx;
			rebindWorkspace;
			source = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({
				usageRecoveryPending: false,
				display: empty(),
				observedIdentityChange: false,
				loginPending: false,
				cancelBusy: false,
				cancelStatus: null,
				busy: null,
				recovery: null,
				error: null,
				smsExpiresAt: null,
				logout: null
			});
			usageFlight = null;
			firstVerifiedMemberId = null;
			epoch = 0;
			readId = 0;
			revision = -1;
			revisionScope;
			accessVersion = 0;
			closed = false;
			operationId = 0;
			operation = null;
			waits = /* @__PURE__ */ new Set();
			directorySnapshot = {
				allowed: false,
				ownerKey: null,
				generation: ""
			};
			/** Read the same first-owner mirror without exposing account or credential data. */
			directoryAccess = {
				getSnapshot: () => {
					const view = this.source.getSnapshot();
					const ownerKey = view.display.status === "authenticated" ? view.display.identity?.memberId ?? null : null;
					const allowed = !this.closed && !view.recovery && !view.busy && !view.observedIdentityChange && this.firstVerifiedMemberId !== null && ownerKey === this.firstVerifiedMemberId;
					const generation = `${this.epoch}:${this.operationId}:${this.accessVersion}`;
					if (this.directorySnapshot.generation !== generation || this.directorySnapshot.allowed !== allowed || this.directorySnapshot.ownerKey !== ownerKey) this.directorySnapshot = {
						allowed,
						ownerKey,
						generation
					};
					return this.directorySnapshot;
				},
				subscribe: (listener) => this.source.subscribe(listener)
			};
			constructor(ctx, rebindWorkspace) {
				this.ctx = ctx;
				this.rebindWorkspace = rebindWorkspace;
			}
			/** Clear before reading a new transport generation; old read and command answers cannot republish. */
			reset() {
				this.disconnect();
				this.load();
			}
			/** Drop observations as soon as the transport disconnects. */
			disconnect() {
				this.epoch++;
				this.readId++;
				this.operationId++;
				this.revision = -1;
				this.revisionScope = void 0;
				this.source.set({
					usageRecoveryPending: !!this.usageFlight,
					display: empty(),
					observedIdentityChange: this.source.getSnapshot().observedIdentityChange,
					loginPending: this.isLoginPending(),
					cancelBusy: !!this.operation?.cancelFlight,
					cancelStatus: null,
					busy: null,
					recovery: this.operation ? this.operation.state === "pending" ? "operation_pending" : "operation_unconfirmed" : null,
					error: null,
					smsExpiresAt: null,
					logout: null
				});
			}
			/** Only an exact Host identity notification can preserve access during a display refresh. */
			changed(revision, event) {
				if (this.closed) return;
				const epoch = this.epoch;
				const update = notification(event, revision), scope = identityScope(this.source.getSnapshot().display);
				const sameScope = update !== void 0 && scope !== void 0 && update.identityScope === scope;
				if (update && update.identityScope === this.revisionScope && revision <= this.revision) return;
				const refresh = sameScope && update.status === "authenticated" && this.canRefreshDisplay();
				this.revision = Number.isSafeInteger(revision) && revision >= 0 ? revision : -1;
				this.revisionScope = update?.identityScope;
				const read = refresh ? this.readId : ++this.readId;
				if (!refresh) {
					this.accessVersion++;
					this.source.update((s) => {
						s.display = empty("verifying", Math.max(0, this.revision));
						s.smsExpiresAt = null;
						if (s.recovery === "operation_checking") s.recovery = this.operation?.state === "pending" ? "operation_pending" : "operation_unconfirmed";
					});
				}
				if (!this.closed && epoch === this.epoch && read === this.readId) this.load(false, update?.identityScope);
			}
			/** A background read preserves only a previously verified current identity lifecycle. */
			canRefreshDisplay() {
				const view = this.source.getSnapshot();
				return !this.closed && !this.operation && !view.busy && !view.recovery && !view.loginPending && !view.observedIdentityChange && view.display.status === "authenticated" && this.firstVerifiedMemberId !== null && view.display.identity?.memberId === this.firstVerifiedMemberId && identityScope(view.display) !== void 0;
			}
			/** Explicit recovery reads only the original operation evidence and current display. */
			async recheck() {
				await this.load(true);
			}
			isLoginPending() {
				return this.operation?.ref?.method === "login" || this.operation?.ref?.method === "loginPassword";
			}
			/** Request a decision on the original ref. Only load(true) may release its fence. */
			async cancelLogin() {
				const pending = this.operation, ref = pending?.ref, epoch = this.epoch;
				if (this.closed || !pending || !ref || !this.isLoginPending() || pending.cancelFlight || [
					"requesting",
					"requested",
					"settled"
				].includes(this.source.getSnapshot().cancelStatus ?? "")) return;
				const current = () => !this.closed && epoch === this.epoch && this.operation === pending;
				try {
					if (typeof this.ctx.remote.membership.cancelOperation !== "function") {
						this.source.update((s) => {
							s.cancelStatus = "unsupported";
						});
						return;
					}
				} catch {
					this.source.update((s) => {
						s.cancelStatus = "unsupported";
					});
					return;
				}
				pending.cancelFlight = true;
				this.source.update((s) => {
					s.cancelBusy = true;
					s.cancelStatus = "requesting";
				});
				if (!current()) {
					pending.cancelFlight = false;
					return;
				}
				let result;
				try {
					result = this.ctx.remote.membership.cancelOperation(ref);
				} catch {
					result = Promise.reject();
				}
				const release = () => {
					pending.cancelFlight = false;
					if (!this.closed && this.operation === pending) this.source.update((s) => {
						s.cancelBusy = false;
					});
				};
				result.then(release, release);
				const answer = await this.wait(result);
				if (!current()) return;
				let status = "unknown";
				if (answer.kind === "result" && answer.value.ok) {
					const value = answer.value.value;
					if (value?.ref?.id === ref.id && value.ref.scope === ref.scope && value.ref.method === ref.method && value.ref.expectedMemberId === ref.expectedMemberId) {
						if (value.decision === "requested" || value.decision === "settled") status = value.decision;
						else if (value.decision === "not_cancellable") {
							if (value.reason === "cleanup_pending" || value.reason === "commit_started") status = value.reason;
							else if (value.reason === "method_not_supported") status = "unsupported";
						}
					}
				}
				this.source.update((s) => {
					s.cancelStatus = status;
				});
				await this.load(true);
			}
			/** Events and reconnection read display only; they never poll operation evidence. */
			async load(checkOperation = false, expectedScope) {
				if (this.closed || this.source.getSnapshot().recovery === "operation_checking") return;
				const epoch = this.epoch, read = ++this.readId, pending = this.operation;
				expectedScope ??= !checkOperation && this.canRefreshDisplay() ? identityScope(this.source.getSnapshot().display) : void 0;
				const current = () => !this.closed && epoch === this.epoch && read === this.readId && this.operation === pending;
				let terminal;
				let checkPriorLogout = false;
				if (checkOperation && pending) {
					const ref = pending.ref;
					let ready = false;
					try {
						ready = !!ref && typeof this.ctx.remote.membership.getOperation === "function";
					} catch {}
					if (!ref || !ready) {
						this.readUnavailable();
						this.source.update((s) => {
							s.recovery = "operation_unrecoverable";
						});
						return;
					}
					this.source.update((s) => {
						s.busy = null;
						s.recovery = "operation_checking";
					});
					if (!current()) return;
					let outcome;
					try {
						outcome = await this.wait(this.ctx.remote.membership.getOperation(ref));
					} catch {
						if (current()) this.readUnavailable();
						return;
					}
					if (!current()) return;
					if (outcome.kind !== "result" || !outcome.value.ok) {
						this.readUnavailable();
						return;
					}
					const evidence = outcome.value.value;
					if (evidence.ref.id !== ref.id || evidence.ref.scope !== ref.scope || evidence.ref.method !== ref.method || evidence.ref.expectedMemberId !== ref.expectedMemberId) {
						pending.state = "unknown";
						this.readUnavailable();
						return;
					}
					if (evidence.state === "failed" || evidence.state === "succeeded") {
						if (evidence.state === "failed" && !operationFailures.includes(evidence.reason) || evidence.state === "failed" && evidence.reason === "MEMBERSHIP_LOGIN_CANCELLED" && !this.isLoginPending() || evidence.state === "succeeded" && evidence.value.kind !== (ref.method === "requestSms" ? "sms" : ref.method === "logout" ? "logout" : "none")) {
							pending.state = "unknown";
							this.readUnavailable();
							return;
						}
						terminal = evidence;
					} else if (evidence.state === "unknown" && ref.method === "logout") {
						pending.state = "unknown";
						checkPriorLogout = true;
					} else {
						pending.state = evidence.state;
						this.readUnavailable();
						return;
					}
				} else if (!pending && !this.canRefreshDisplay()) this.source.update((s) => {
					s.recovery = "checking";
				});
				if (!current()) return;
				let result;
				try {
					result = this.ctx.remote.membership.getDisplay();
				} catch {
					if (current()) this.readUnavailable();
					return;
				}
				const outcome = await this.wait(result);
				if (!current()) return;
				if (outcome.kind !== "result" || !outcome.value.ok) {
					this.readUnavailable();
					return;
				}
				const display = outcome.value.value;
				if (display.schemaVersion !== 1 || !Number.isSafeInteger(display.revision) || display.revision < 0 || display.revision < this.revision && (identityScope(display) === this.revisionScope || !checkOperation && this.revisionScope === void 0) || (display.notificationVersion !== void 0 || display.identityScope !== void 0) && identityScope(display) === void 0 || expectedScope !== void 0 && identityScope(display) !== expectedScope || terminal && display.operationScope !== terminal.settledScope || terminal?.state === "failed" && terminal.reason === "MEMBERSHIP_LOGIN_CANCELLED" && (display.status !== "signed_out" || display.reason !== "login_required" || display.identity !== null)) {
					if (pending) pending.state = "unknown";
					this.readUnavailable();
					return;
				}
				const logoutRecovery = checkPriorLogout && display.status === "signed_out" && display.identity === null && display.priorLogoutRecoveryAvailable === true && typeof display.operationScope === "string" && display.operationScope.length > 0 && display.operationScope.length <= 200;
				if (checkPriorLogout && !logoutRecovery) {
					this.readUnavailable();
					return;
				}
				const prior = this.source.getSnapshot().display;
				if (display.status !== prior.status || display.identity?.memberId !== prior.identity?.memberId || identityScope(display) !== identityScope(prior)) this.accessVersion++;
				this.revision = display.revision;
				this.revisionScope = identityScope(display);
				const memberId = display.status === "authenticated" ? display.identity?.memberId : void 0;
				if (memberId !== void 0) this.firstVerifiedMemberId ??= memberId;
				let workspaceRebound = false;
				if (memberId !== void 0 && memberId !== this.firstVerifiedMemberId && this.firstVerifiedMemberId !== null && terminal?.state === "succeeded" && pending?.fromSignedOut && pending.ref?.expectedMemberId === null && (pending.ref.method === "login" || pending.ref.method === "loginPassword")) {
					let rebound = false;
					try {
						rebound = this.rebindWorkspace?.(this.firstVerifiedMemberId, memberId) === true;
					} catch {}
					if (!current()) return;
					if (!rebound) {
						pending.state = "unknown";
						this.readUnavailable();
						return;
					}
					this.firstVerifiedMemberId = memberId;
					workspaceRebound = true;
				}
				if (terminal || logoutRecovery) this.operation = null;
				this.source.update((s) => {
					s.cancelBusy = !!this.operation?.cancelFlight;
					if (workspaceRebound) s.observedIdentityChange = false;
					else if (memberId !== void 0 && memberId !== this.firstVerifiedMemberId) s.observedIdentityChange = true;
					if (logoutRecovery) {
						s.loginPending = false;
						s.cancelBusy = false;
						s.cancelStatus = null;
						s.busy = null;
						s.error = null;
						s.logout = {
							local: "signed_out",
							remote: "unconfirmed"
						};
					}
					if (terminal) {
						s.loginPending = false;
						s.cancelBusy = false;
						s.cancelStatus = null;
						s.busy = null;
						s.error = terminal.state === "failed" ? terminal.reason : null;
						if (terminal.state === "succeeded") {
							if (terminal.value.kind === "sms") s.smsExpiresAt = terminal.value.expiresAt;
							if (terminal.value.kind === "logout") s.logout = {
								local: terminal.value.local,
								remote: terminal.value.remote
							};
						}
					}
					if (this.operation) {
						s.display = empty(s.busy ? "verifying" : "unavailable", display.revision);
						if (!s.busy) s.recovery = !this.operation.ref ? "operation_unrecoverable" : this.operation.state === "pending" ? "operation_pending" : "operation_unconfirmed";
					} else if (display.status === "verifying") {
						s.display = empty("unavailable", display.revision);
						s.recovery = "owner_verifying";
					} else {
						s.display = display;
						s.recovery = display.status === "authenticated" || display.status === "signed_out" || display.status === "error" ? null : "display_unavailable";
						if (!terminal && !s.recovery && s.error === "MEMBERSHIP_SESSION_UNAVAILABLE") s.error = null;
					}
				});
			}
			readUnavailable() {
				this.accessVersion++;
				this.source.update((s) => {
					s.cancelBusy = !!this.operation?.cancelFlight;
					s.display = empty("unavailable", Math.max(0, this.revision));
					s.busy = null;
					s.recovery = this.operation ? !this.operation.ref ? "operation_unrecoverable" : this.operation.state === "pending" ? "operation_pending" : "operation_unconfirmed" : "display_unavailable";
					s.error ??= "MEMBERSHIP_SESSION_UNAVAILABLE";
				});
			}
			/** Bound presentation waits without cancelling or declaring the underlying operation complete. */
			wait(promise) {
				return new Promise((resolve) => {
					const finish = (value) => {
						clearTimeout(timer);
						this.waits.delete(expire);
						resolve(value);
					};
					const expire = () => finish({ kind: "timeout" });
					const timer = setTimeout(expire, DISPLAY_WAIT_MS);
					this.waits.add(expire);
					promise.then((value) => finish({
						kind: "result",
						value
					}), () => finish({ kind: "rejected" }));
				});
			}
			/** Explicit reporting only; never infer settlement or start a second in-flight attempt. */
			async recoverUsage(expectedMemberId, expectedRevision) {
				const captured = this.source.getSnapshot().display, epoch = this.epoch;
				const current = () => {
					const view = this.source.getSnapshot();
					return !this.closed && epoch === this.epoch && view.display === captured && this.ctx.get("connection").state.getSnapshot() === "connected" && view.display.status === "authenticated" && view.display.identity?.memberId === expectedMemberId && view.display.revision === expectedRevision && !view.busy && !view.recovery && !view.observedIdentityChange;
				};
				if (!current()) return "stale";
				if (this.usageFlight) return "timeout";
				let remote;
				try {
					remote = this.ctx.remote.membership;
					if (typeof remote.recoverUsage !== "function") return "unavailable";
				} catch {
					return "unavailable";
				}
				const flight = {};
				this.usageFlight = flight;
				const release = () => {
					if (this.usageFlight !== flight) return;
					this.usageFlight = null;
					if (!this.closed) this.source.update((s) => {
						s.usageRecoveryPending = false;
					});
				};
				this.source.update((s) => {
					s.usageRecoveryPending = true;
				});
				if (!current()) {
					release();
					return "stale";
				}
				let result;
				try {
					result = remote.recoverUsage(expectedMemberId, expectedRevision);
				} catch {
					result = Promise.reject();
				}
				result.then(release, release);
				const answer = await this.wait(result);
				if (!current()) return "stale";
				if (answer.kind === "timeout") return "timeout";
				if (answer.kind !== "result") return "failed";
				if (!answer.value?.ok) return answer.value?.error?.code === "membership/rejected" && answer.value.error.details?.reason === "MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE" ? "unavailable" : "failed";
				const value = answer.value.value;
				if (!value || Object.keys(value).sort().join(",") !== "memberId,outcome,revision" || value.memberId !== expectedMemberId || value.revision !== expectedRevision || value.outcome !== "attempted") return "failed";
				return "attempted";
			}
			/** Send only user-entered phone, the observed owner and a unique operation reference. */
			async requestSms(phone, expectedMemberId) {
				await this.perform("sms", "requestSms", expectedMemberId, (ref) => this.ctx.remote.membership.requestSms(phone, expectedMemberId, ref));
			}
			/** The Host owns authentication, persistence and attributable completion evidence. */
			async login(phone, code, expectedMemberId) {
				await this.perform("login", "login", expectedMemberId, (ref) => this.ctx.remote.membership.login(phone, code, expectedMemberId, ref));
			}
			/** Passwords remain in the original call closure, never in the pending operation. */
			async loginPassword(phone, password, expectedMemberId, acknowledgedLogoutScope) {
				const view = this.source.getSnapshot(), eligibleScope = priorLogoutRecoveryScope(view);
				if (acknowledgedLogoutScope !== void 0 && (expectedMemberId !== null || acknowledgedLogoutScope !== eligibleScope)) return;
				if (view.display.priorLogoutRecoveryAvailable === true && acknowledgedLogoutScope === void 0) return;
				await this.perform("login", "loginPassword", expectedMemberId, (ref) => acknowledgedLogoutScope === void 0 ? this.ctx.remote.membership.loginPassword(phone, password, expectedMemberId, ref, void 0) : this.ctx.remote.membership.loginPassword(phone, password, expectedMemberId, ref, true));
			}
			/** Capture expectedMemberId at the action boundary, never from a late response. */
			async refresh(expectedMemberId) {
				await this.perform("refresh", "refresh", expectedMemberId, (ref) => this.ctx.remote.membership.refresh(expectedMemberId, ref));
			}
			/** Unknown remote revocation cannot be promoted to a successful operation. */
			async logout(expectedMemberId) {
				await this.perform("logout", "logout", expectedMemberId, (ref) => this.ctx.remote.membership.logout(expectedMemberId, ref));
			}
			/** Drop publications and UI timers; disposal does not assert completion of a Host operation. */
			dispose() {
				this.closed = true;
				this.epoch++;
				this.readId++;
				this.operationId++;
				for (const expire of this.waits) expire();
				this.source.set({
					usageRecoveryPending: false,
					display: empty(),
					observedIdentityChange: this.source.getSnapshot().observedIdentityChange,
					loginPending: false,
					cancelBusy: false,
					cancelStatus: null,
					busy: null,
					recovery: null,
					error: null,
					smsExpiresAt: null,
					logout: null
				});
			}
			async perform(operation, method, expectedMemberId, call) {
				const view = this.source.getSnapshot();
				if (this.closed || this.operation || view.busy || view.recovery || view.observedIdentityChange || ![
					"signed_out",
					"authenticated",
					"error"
				].includes(view.display.status)) return;
				let ref;
				try {
					const scope = view.display.operationScope;
					if (typeof scope === "string" && scope.length > 0 && scope.length <= 200 && (expectedMemberId === null || expectedMemberId.length > 0 && expectedMemberId.length <= 200) && typeof this.ctx.remote.membership?.[method] === "function" && typeof this.ctx.remote.membership.getOperation === "function" && typeof globalThis.crypto?.getRandomValues === "function") ref = {
						id: randomUUID(),
						scope,
						method,
						expectedMemberId
					};
				} catch {}
				if (!ref) {
					this.source.update((s) => {
						s.busy = null;
						s.display = empty("unavailable", Math.max(0, this.revision));
						s.recovery = "component_unavailable";
					});
					return;
				}
				const epoch = this.epoch, id = ++this.operationId;
				const pending = {
					id,
					state: "pending",
					ref,
					fromSignedOut: view.display.status === "signed_out" && view.display.identity === null
				};
				this.operation = pending;
				this.readId++;
				this.source.update((s) => {
					s.loginPending = this.isLoginPending();
					s.cancelBusy = false;
					s.cancelStatus = null;
					s.busy = operation;
					s.error = null;
					s.logout = null;
					if (operation !== "sms") s.display = empty("verifying", Math.max(0, this.revision));
				});
				if (this.closed || epoch !== this.epoch || id !== this.operationId) {
					this.operation = null;
					if (!this.closed) this.load();
					return;
				}
				const completed = async (unknown) => {
					if (this.closed || this.operation !== pending || epoch !== this.epoch || id !== this.operationId) return;
					if (unknown) pending.state = "unknown";
					if (this.source.getSnapshot().recovery !== "operation_checking") this.readUnavailable();
					await this.load(true);
				};
				let result;
				try {
					result = call(ref);
				} catch {
					result = Promise.reject();
				}
				const completion = result.then((value) => completed(!value.ok), () => completed(true));
				const outcome = await this.wait(completion);
				if (outcome.kind !== "result" && !this.closed && this.operation === pending && epoch === this.epoch && this.source.getSnapshot().recovery !== "operation_checking") {
					if (outcome.kind === "rejected") pending.state = "unknown";
					this.readUnavailable();
					this.load(true);
				}
			}
		};
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/HUIZUO-LOGIN-FIX-20261013-NJGvQp/core/packages/client/ui-membership/src/client/MemberLogin.module.css.mjs
		const css$1 = ".EmdSiG_access,.EmdSiG_retained{width:100%;height:100%;min-height:0}.EmdSiG_retained[hidden]{display:none}.EmdSiG_switching{background:var(--dsw-alias-bg-base);height:100%;color:var(--dsw-alias-label-primary);flex-direction:column;justify-content:center;align-items:center;display:flex}.EmdSiG_workspace{height:100%;min-height:0;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font:inherit;grid-template-columns:minmax(180px,20%) 1fr;display:grid}.EmdSiG_workspace button,.EmdSiG_dialog button{font:inherit;cursor:pointer}.EmdSiG_workspace button:disabled,.EmdSiG_dialog button:disabled{cursor:default;opacity:.4}.EmdSiG_sidebar{border-right:.5px solid var(--dsw-alias-border-l2);flex-direction:column;padding:28px 18px 40px;display:flex}.EmdSiG_brand{align-items:center;gap:14px;margin:0 10px 30px;font-size:28px;display:flex}.EmdSiG_newTask{border-radius:var(--dsw-radius-md);min-height:50px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border:none}.EmdSiG_sidebar>p{color:var(--dsw-alias-label-tertiary);margin:40px 8px 20px}.EmdSiG_emptyWorkspace{color:var(--dsw-alias-label-tertiary);gap:22px;margin:8px 14px;display:flex}.EmdSiG_sidebar>.EmdSiG_primary{margin-top:auto}.EmdSiG_main{flex-direction:column;justify-content:center;align-items:center;min-width:0;padding:40px 7%;display:flex}.EmdSiG_welcome{align-items:center;gap:16px;min-width:0;max-width:100%;display:flex}.EmdSiG_welcome h1{overflow-wrap:anywhere;min-width:0;margin:0;font-size:clamp(24px,2.3vw,38px);font-weight:600}.EmdSiG_badge{border-radius:var(--dsw-radius-xl);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);margin:20px 0 56px;padding:5px 14px}.EmdSiG_composer{border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-sizing:border-box;width:100%;min-height:146px;color:var(--dsw-alias-label-tertiary);padding:20px}.EmdSiG_composer p{margin:0;font-size:18px}.EmdSiG_composer>div{justify-content:space-between;margin-top:42px;display:flex}.EmdSiG_composer button{color:inherit;background:0 0;border:none;font-size:28px}.EmdSiG_composer button:last-child{corner-shape:round;background:var(--dsw-alias-interactive-bg-hover);border-radius:50%;width:42px;height:42px}.EmdSiG_hint{color:var(--dsw-alias-label-tertiary);text-align:center;font-size:14px}.EmdSiG_primary{border-radius:var(--dsw-radius-md);color:#fff;background:var(--dsw-alias-link,#287eff);border:none;width:100%;min-height:52px;transition:filter .12s}.EmdSiG_primary:hover:not(:disabled){filter:brightness(1.1)}.EmdSiG_modal.EmdSiG_modal{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);width:min(652px,100vw - 32px);max-height:calc(100dvh - 32px);padding:0;overflow-y:auto}.EmdSiG_dialog{color:var(--dsw-alias-label-primary);padding:40px 48px;font-size:18px;animation:.14s ease-out EmdSiG_appear;position:relative}.EmdSiG_dialog header{text-align:center}.EmdSiG_dialog h2{margin:20px 0 10px;font-size:28px}.EmdSiG_dialog header p{color:var(--dsw-alias-label-secondary);margin:0}.EmdSiG_close{color:var(--dsw-alias-label-secondary);background:0 0;border:none;width:40px;height:40px;position:absolute;top:20px;right:22px;font-size:28px!important}.EmdSiG_tabs{border-bottom:.5px solid var(--dsw-alias-border-l2);margin:24px 0 30px;display:flex}.EmdSiG_tabs button{color:var(--dsw-alias-label-secondary);background:0 0;border:none;border-bottom:3px solid #0000;flex:1;padding:12px;position:relative}.EmdSiG_tabs [aria-selected=true]{color:var(--dsw-alias-label-primary)}.EmdSiG_tabs [aria-selected=true]:after{content:\"\";background:var(--dsw-alias-link);width:100px;height:3px;position:absolute;bottom:-3px;left:calc(50% - 50px)}.EmdSiG_label{margin:26px 0 12px;display:block}.EmdSiG_input{border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-module-platform);align-items:center;gap:18px;min-height:62px;padding:0 20px;display:flex}.EmdSiG_input>span{border-right:.5px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);padding-right:20px}.EmdSiG_input input{width:100%;min-width:0;color:inherit;font:inherit;outline-offset:3px;background:0 0;border:none;padding:12px 0}.EmdSiG_input button{color:var(--dsw-alias-label-secondary);background:0 0;border:none;padding:8px 0 8px 8px;display:flex}.EmdSiG_agreement{flex-wrap:wrap;align-items:center;gap:8px;margin:26px 0;font-size:16px;display:flex}.EmdSiG_agreement label{color:var(--dsw-alias-label-secondary);align-items:center;gap:10px;display:flex}.EmdSiG_agreement input{width:22px;height:22px;accent-color:var(--dsw-alias-link);margin:0}.EmdSiG_agreement button{color:var(--dsw-alias-link);background:0 0;border:none;padding:0}.EmdSiG_note{font-size:14px;line-height:1.5}.EmdSiG_register{flex-direction:column;justify-content:center;gap:24px;min-height:280px;line-height:1.6;display:flex}@keyframes EmdSiG_appear{0%{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}@media (prefers-reduced-motion:reduce){.EmdSiG_dialog{animation:none}.EmdSiG_primary{transition:none}}@media (width<=640px){.EmdSiG_workspace{grid-template-columns:150px 1fr}.EmdSiG_sidebar{padding:20px 10px}.EmdSiG_brand{gap:6px;margin-inline:0;font-size:20px}.EmdSiG_brand>span,.EmdSiG_brand img{max-width:28px;max-height:28px}.EmdSiG_main{padding:20px 5%}.EmdSiG_welcome{text-align:center;flex-direction:column}.EmdSiG_dialog{padding:32px 24px}.EmdSiG_dialog h2{font-size:24px}.EmdSiG_agreement{font-size:14px}}.EmdSiG_retry{color:var(--dsw-alias-link);background:0 0;border:none;padding:8px}.EmdSiG_composer p{align-items:center;gap:8px;display:flex}";
		const tagId$1 = "@deepseek-ai/dsh-client-ui-membership/MemberLogin.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-membership";
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			document.head.appendChild(tag);
		}
		var MemberLogin_module_css_default = {
			"access": "EmdSiG_access",
			"agreement": "EmdSiG_agreement",
			"appear": "EmdSiG_appear",
			"badge": "EmdSiG_badge",
			"brand": "EmdSiG_brand",
			"close": "EmdSiG_close",
			"composer": "EmdSiG_composer",
			"dialog": "EmdSiG_dialog",
			"emptyWorkspace": "EmdSiG_emptyWorkspace",
			"hint": "EmdSiG_hint",
			"input": "EmdSiG_input",
			"label": "EmdSiG_label",
			"main": "EmdSiG_main",
			"modal": "EmdSiG_modal",
			"newTask": "EmdSiG_newTask",
			"note": "EmdSiG_note",
			"primary": "EmdSiG_primary",
			"register": "EmdSiG_register",
			"retained": "EmdSiG_retained",
			"retry": "EmdSiG_retry",
			"sidebar": "EmdSiG_sidebar",
			"switching": "EmdSiG_switching",
			"tabs": "EmdSiG_tabs",
			"welcome": "EmdSiG_welcome",
			"workspace": "EmdSiG_workspace"
		};
		//#endregion
		//#region src/client/MemberLogin.tsx
		/** Guest presentation consumes only the existing Host-verified membership display. */
		/** Keep same-owner drafts mounted; switch only after the shared mirror completed workspace rebinding. */
		function MemberAccess(props) {
			const session = props.useMembership((state) => state);
			const display = session.display;
			const verifiedOwner = display.status === "authenticated" ? display.identity?.memberId ?? null : null;
			const [owner, setOwner] = (0, react.useState)(verifiedOwner);
			(0, react.useLayoutEffect)(() => {
				if (verifiedOwner !== null && !session.observedIdentityChange && !session.recovery && !session.busy) setOwner(verifiedOwner);
			}, [
				verifiedOwner,
				session.observedIdentityChange,
				session.recovery,
				session.busy
			]);
			const unlocked = !session.recovery && !session.busy && owner !== null && owner === verifiedOwner && !session.observedIdentityChange;
			const retained = (0, react.useRef)(null);
			(0, react.useLayoutEffect)(() => {
				retained.current?.toggleAttribute("inert", !unlocked);
			}, [unlocked, owner]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: MemberLogin_module_css_default.access,
				children: [owner !== null && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					ref: retained,
					hidden: !unlocked,
					"aria-hidden": !unlocked || void 0,
					className: MemberLogin_module_css_default.retained,
					children: props.children
				}, owner), !unlocked && (verifiedOwner !== null && owner !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: MemberLogin_module_css_default.switching,
					role: "status",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberBrandMark, { size: 56 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: props.t("member.entry.switchPending") })]
				}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLoginWorkspace, { ...props }))]
			});
		}
		/** A guest workspace contains no business controls or prior account content. */
		function MemberLoginWorkspace(props) {
			const { t, useMembership } = props;
			const session = useMembership((state) => state);
			const [open, setOpen] = (0, react.useState)(false);
			const trigger = (0, react.useRef)(null);
			const guest = (0, react.useRef)(null);
			(0, react.useLayoutEffect)(() => {
				guest.current?.toggleAttribute("inert", open);
			}, [open]);
			const close = () => {
				setOpen(false);
				queueMicrotask(() => trigger.current?.focus());
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: MemberLogin_module_css_default.workspace,
				ref: guest,
				"aria-hidden": open || void 0,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("aside", {
					className: MemberLogin_module_css_default.sidebar,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: MemberLogin_module_css_default.brand,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberBrandMark, { size: 48 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("member.brand") })]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							disabled: true,
							className: MemberLogin_module_css_default.newTask,
							children: ["＋ ", t("member.entry.newTask")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.entry.workspaces") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: MemberLogin_module_css_default.emptyWorkspace,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconFolderOpenOutlineRegular, { size: 24 }), t("member.entry.workspaceAfterLogin")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							ref: trigger,
							type: "button",
							className: MemberLogin_module_css_default.primary,
							onClick: () => setOpen(true),
							children: t("member.entry.goLogin")
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("main", {
					className: MemberLogin_module_css_default.main,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: MemberLogin_module_css_default.welcome,
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberBrandMark, { size: 56 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h1", { children: t("member.entry.headline") })]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: MemberLogin_module_css_default.badge,
							children: t("member.entry.workbench")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: MemberLogin_module_css_default.composer,
							"aria-disabled": "true",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
									width: "18",
									height: "20",
									viewBox: "0 0 24 24",
									fill: "none",
									stroke: "currentColor",
									strokeWidth: "1.7",
									"aria-hidden": "true",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
										x: "5",
										y: "10",
										width: "14",
										height: "11",
										rx: "2"
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M8 10V6a4 4 0 0 1 8 0v4" })]
								}),
								" ",
								t("member.entry.composer")
							] }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								disabled: true,
								"aria-label": t("member.entry.attachment"),
								children: "＋"
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								disabled: true,
								"aria-label": t("member.entry.send"),
								children: "↑"
							})] })]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: MemberLogin_module_css_default.hint,
							role: "status",
							children: t(session.display.status === "signed_out" ? "member.entry.loginHint" : session.display.status === "verifying" ? "member.entry.restoring" : "member.entry.connectionUnknown")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLoginCancellation, { ...props }),
						session.recovery && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: MemberLogin_module_css_default.hint,
							role: "status",
							children: t(`member.recovery.${session.recovery}`)
						}),
						(session.recovery || session.display.status === "error" || session.display.status === "unavailable") && props.memberActions.recheck && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: MemberLogin_module_css_default.retry,
							disabled: session.recovery === "checking" || session.recovery === "operation_checking" || session.recovery === "operation_unrecoverable",
							onClick: () => void props.memberActions.recheck?.(),
							children: t(session.recovery === "operation_pending" || session.recovery === "operation_unconfirmed" || session.recovery === "operation_checking" ? "member.checkOperation" : "member.recheckIdentity")
						}),
						(session.display.status === "error" || session.display.status === "unavailable") && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberConnectionCheck, { ...props }),
						session.display.status === "signed_out" && session.display.reason && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: MemberLogin_module_css_default.hint,
							children: t(`member.sessionReason.${session.display.reason}`)
						})
					]
				})]
			}), open && /* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLoginDialog, {
				...props,
				onClose: close
			})] });
		}
		/** Password entry is local and discarded on close, tab change, identity change and submit. */
		function MemberLoginDialog({ useMembership, memberActions, t, onClose }) {
			const session = useMembership((state) => state);
			const [tab, setTab] = (0, react.useState)("login");
			const [phone, setPhone] = (0, react.useState)(""), [password, setPassword] = (0, react.useState)("");
			const [shown, setShown] = (0, react.useState)(false), [agreed, setAgreed] = (0, react.useState)(false);
			const [unexpectedFailure, setUnexpectedFailure] = (0, react.useState)(false);
			const [acknowledgedSnapshot, setAcknowledgedSnapshot] = (0, react.useState)();
			const [legal, setLegal] = (0, react.useState)(null);
			const body = (0, react.useRef)(null);
			const submitted = (0, react.useRef)(false);
			const recoveryScope = priorLogoutRecoveryScope(session);
			const confirmationRequired = recoveryScope !== void 0 && acknowledgedSnapshot !== session;
			const busy = !!session.busy || !!session.recovery || session.display.status === "verifying" || confirmationRequired;
			const available = session.display.status === "signed_out" || session.display.status === "error";
			(0, react.useEffect)(() => {
				setPassword("");
				setShown(false);
			}, [session.display.revision, session.display.status]);
			(0, react.useEffect)(() => {
				if (session.display.status === "authenticated" && session.display.identity) onClose();
			}, [
				session.display.status,
				session.display.identity,
				onClose
			]);
			(0, react.useLayoutEffect)(() => {
				const root = body.current;
				if (!root) return;
				const focusables = () => [...root.querySelectorAll("button:not(:disabled), input:not(:disabled), [tabindex=\"0\"]")];
				const first = () => focusables()[0]?.focus();
				first();
				const focus = (event) => {
					if (event.target instanceof Node && !root.contains(event.target)) first();
				};
				const key = (event) => {
					if (event.key !== "Tab") return;
					const items = focusables(), index = items.indexOf(document.activeElement);
					if (event.shiftKey && index <= 0) {
						event.preventDefault();
						items.at(-1)?.focus();
					} else if (!event.shiftKey && (index < 0 || index === items.length - 1)) {
						event.preventDefault();
						first();
					}
				};
				document.addEventListener("focusin", focus);
				root.addEventListener("keydown", key);
				return () => {
					document.removeEventListener("focusin", focus);
					root.removeEventListener("keydown", key);
				};
			}, []);
			const select = (next) => {
				setTab(next);
				setPassword("");
				setShown(false);
				setLegal(null);
				setAcknowledgedSnapshot(void 0);
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
				open: true,
				headless: true,
				title: t("member.entry.welcome"),
				onClose,
				className: MemberLogin_module_css_default.modal,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					ref: body,
					className: MemberLogin_module_css_default.dialog,
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: MemberLogin_module_css_default.close,
							"aria-label": t("member.entry.close"),
							onClick: onClose,
							children: "×"
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberBrandMark, { size: 64 }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: t("member.entry.welcome") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.entry.subtitle") })
						] }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							role: "tablist",
							"aria-label": t("member.entry.accountAccess"),
							className: MemberLogin_module_css_default.tabs,
							children: ["login", "register"].map((id) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								id: `member-${id}-tab`,
								role: "tab",
								"aria-selected": tab === id,
								"aria-controls": "member-login-panel",
								tabIndex: tab === id ? 0 : -1,
								onClick: () => select(id),
								onKeyDown: (event) => {
									if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
										event.preventDefault();
										const next = id === "login" ? "register" : "login";
										select(next);
										document.getElementById(`member-${next}-tab`)?.focus();
									}
								},
								children: t(`member.entry.${id}`)
							}, id))
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(MemberLoginCancellation, {
							useMembership,
							memberActions,
							t
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							role: "tabpanel",
							id: "member-login-panel",
							"aria-labelledby": `member-${tab}-tab`,
							children: tab === "register" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: MemberLogin_module_css_default.register,
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									role: "status",
									children: t("member.entry.registrationUnavailable")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: MemberLogin_module_css_default.primary,
									onClick: () => select("login"),
									children: t("member.entry.existingLogin")
								})]
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("form", {
								onSubmit: (event) => {
									event.preventDefault();
									if (!available || busy || submitted.current || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword) return;
									submitted.current = true;
									setUnexpectedFailure(false);
									const entered = password, acknowledged = acknowledgedSnapshot === session ? recoveryScope : void 0;
									setPassword("");
									setShown(false);
									setAcknowledgedSnapshot(void 0);
									(acknowledged === void 0 ? memberActions.loginPassword(phone, entered, null) : memberActions.loginPassword(phone, entered, null, acknowledged)).catch(() => {
										setUnexpectedFailure(true);
									}).finally(() => {
										submitted.current = false;
									});
								},
								children: [
									recoveryScope !== void 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: MemberLogin_module_css_default.note,
										role: "status",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.priorLogout.explanation") }), confirmationRequired ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											className: MemberLogin_module_css_default.primary,
											onClick: () => {
												setAcknowledgedSnapshot(session);
												setPassword("");
												setShown(false);
											},
											children: t("member.priorLogout.confirm")
										}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: t("member.priorLogout.ready") })]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: MemberLogin_module_css_default.label,
										htmlFor: "member-login-phone",
										children: t("member.phone")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: MemberLogin_module_css_default.input,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											"aria-label": t("member.entry.phoneRegion"),
											children: "+86"
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "member-login-phone",
											type: "tel",
											inputMode: "numeric",
											autoComplete: "username",
											maxLength: 11,
											placeholder: t("member.entry.phonePlaceholder"),
											value: phone,
											disabled: !available || busy,
											onChange: (event) => {
												setPhone(event.target.value);
												setPassword("");
											}
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("label", {
										className: MemberLogin_module_css_default.label,
										htmlFor: "member-login-password",
										children: t("member.password")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: MemberLogin_module_css_default.input,
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
											id: "member-login-password",
											type: shown ? "text" : "password",
											autoComplete: "current-password",
											placeholder: t("member.entry.passwordPlaceholder"),
											value: password,
											disabled: !available || busy,
											onChange: (event) => setPassword(event.target.value)
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
											type: "button",
											"aria-label": t(shown ? "member.entry.hidePassword" : "member.entry.showPassword"),
											"aria-pressed": shown,
											disabled: busy,
											onClick: () => setShown(!shown),
											children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
												width: "24",
												height: "24",
												viewBox: "0 0 24 24",
												fill: "none",
												stroke: "currentColor",
												strokeWidth: "1.7",
												"aria-hidden": "true",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
													cx: "12",
													cy: "12",
													r: "3"
												})]
											})
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: MemberLogin_module_css_default.agreement,
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
												type: "checkbox",
												checked: agreed,
												disabled: busy,
												onChange: (event) => setAgreed(event.target.checked)
											}), t("member.entry.agreement")] }),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												onClick: () => setLegal("terms"),
												children: t("member.entry.terms")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												onClick: () => setLegal("privacy"),
												children: t("member.privacy")
											})
										]
									}),
									legal && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "status",
										className: MemberLogin_module_css_default.note,
										children: t("member.entry.legalUnavailable")
									}),
									unexpectedFailure && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "alert",
										className: MemberLogin_module_css_default.note,
										children: t("member.error.MEMBERSHIP_SESSION_UNAVAILABLE")
									}),
									session.recovery && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "status",
										className: MemberLogin_module_css_default.note,
										children: t(`member.recovery.${session.recovery}`)
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										disabled: session.recovery === "checking" || session.recovery === "operation_checking" || session.recovery === "operation_unrecoverable" || !memberActions.recheck,
										onClick: () => void memberActions.recheck?.(),
										children: t(session.recovery === "operation_pending" || session.recovery === "operation_unconfirmed" || session.recovery === "operation_checking" ? "member.checkOperation" : "member.recheckIdentity")
									})] }),
									session.error && session.error !== "MEMBERSHIP_LOGIN_CANCELLED" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "alert",
										className: MemberLogin_module_css_default.note,
										children: t(`member.error.${session.error}`)
									}),
									(!available || !memberActions.loginPassword) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "status",
										className: MemberLogin_module_css_default.note,
										children: t(session.busy ? "member.entry.restoring" : "member.entry.connectionUnknown")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "submit",
										className: MemberLogin_module_css_default.primary,
										disabled: !available || busy || !/^1\d{10}$/.test(phone) || !password || !agreed || !memberActions.loginPassword,
										children: t(session.busy ? "member.busy" : "member.entry.login")
									})
								]
							})
						})
					]
				})
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/HUIZUO-LOGIN-FIX-20261013-NJGvQp/core/packages/client/ui-membership/src/client/MemberAccount.module.css.mjs
		const css = ".eY7x_G_trigger,.eY7x_G_popup button,.eY7x_G_fee{font:inherit;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-sm);cursor:pointer;background:0 0;border:0;padding:10px}.eY7x_G_trigger{align-items:center;gap:10px;width:100%;display:flex}.eY7x_G_trigger,.eY7x_G_popup{font-size:14px;line-height:normal}.eY7x_G_popup{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);z-index:100;box-sizing:border-box;border-radius:var(--dsw-radius-md);width:max-content;min-width:min(246px,100vw - 24px);max-width:calc(100vw - 24px);box-shadow:var(--dsw-elevation-panel);color:var(--dsw-alias-label-primary);border:0;padding:6px;position:fixed;overflow-x:auto}.eY7x_G_popupClosed{box-shadow:none;pointer-events:none;padding:0;top:auto;bottom:56px;left:12px}.eY7x_G_popupClosed>p,.eY7x_G_popupClosed>button,.eY7x_G_popupClosed>.eY7x_G_balanceRow{display:none}.eY7x_G_nativeActions{pointer-events:auto}.eY7x_G_popup p{margin:8px 10px}.eY7x_G_popup>button,.eY7x_G_nativeActions{text-align:left;width:100%}.eY7x_G_popup .eY7x_G_row,.eY7x_G_popup .eY7x_G_nativeActions button[aria-haspopup=dialog]{box-sizing:border-box;width:100%;height:auto;min-height:32px;font:inherit;text-align:left;white-space:nowrap;align-items:center;gap:8px;margin:0;padding:6px 8px;display:flex}.eY7x_G_row>svg,.eY7x_G_trigger>svg{flex:none}.eY7x_G_label{text-align:left;flex:1}.eY7x_G_amount{font-weight:inherit;white-space:nowrap;font-variant-numeric:tabular-nums;flex:none}.eY7x_G_balanceRow{align-items:center;display:flex}.eY7x_G_balanceRow button:first-child{text-align:left;flex:1}.eY7x_G_trigger:hover,.eY7x_G_popup button:hover{background:var(--dsw-alias-interactive-bg-hover)}.eY7x_G_popup button:disabled{opacity:.5;cursor:not-allowed}.eY7x_G_trigger:focus-visible,.eY7x_G_popup button:focus-visible,.eY7x_G_fee:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}.eY7x_G_fee{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.eY7x_G_trigger svg{color:var(--dsw-alias-link)}.eY7x_G_popupClosed{border:0}.eY7x_G_trigger{color:var(--dsw-alias-link);background:color-mix(in srgb,var(--dsw-alias-link) 8%,var(--dsw-alias-bg-base));font-weight:600}.eY7x_G_triggerLabel{text-align:left;flex:1}.eY7x_G_identity{white-space:nowrap;align-items:center;gap:8px;padding:6px 8px;display:flex}.eY7x_G_balanceRow{border-block:.5px solid var(--dsw-alias-border-l2);background:color-mix(in srgb,var(--dsw-alias-link) 6%,var(--dsw-alias-bg-base))}.eY7x_G_nativeActions{padding:0}.eY7x_G_nativeActions>div{width:100%;margin:0}.eY7x_G_nativeActions button[aria-haspopup=dialog]:after{content:\"\";border-top:1px solid;border-right:1px solid;flex:none;width:5px;height:5px;margin-left:auto;transform:rotate(45deg)}.eY7x_G_logoutRow{border-top:.5px solid var(--dsw-alias-border-l2);margin-top:4px;padding-top:4px}.eY7x_G_nativeActions>button{text-align:left;width:100%;display:flex}.eY7x_G_popupClosed .eY7x_G_nativeActions{border:0;padding:0}.eY7x_G_statusNote{color:var(--dsw-alias-label-secondary);padding:0 8px;font-size:12px;display:block}.eY7x_G_statusNote:empty{display:none}";
		const tagId = "@deepseek-ai/dsh-client-ui-membership/MemberAccount.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-membership";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var MemberAccount_module_css_default = {
			"amount": "eY7x_G_amount",
			"balanceRow": "eY7x_G_balanceRow",
			"fee": "eY7x_G_fee",
			"identity": "eY7x_G_identity",
			"label": "eY7x_G_label",
			"logoutRow": "eY7x_G_logoutRow",
			"nativeActions": "eY7x_G_nativeActions",
			"popup": "eY7x_G_popup",
			"popupClosed": "eY7x_G_popupClosed",
			"row": "eY7x_G_row",
			"statusNote": "eY7x_G_statusNote",
			"trigger": "eY7x_G_trigger",
			"triggerLabel": "eY7x_G_triggerLabel"
		};
		//#endregion
		//#region src/client/MemberAccount.tsx
		/** Native account popup and five-page member surface, retaining the chat workspace. */
		/** Reset private interaction state on an authoritative member change.
		* @param props - Safe display fields and callbacks.
		* @returns Account controls isolated to one identity.
		*/
		function MemberAccount(props) {
			const session = props.useMembership((state) => state);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AccountBody, {
				...props,
				display: session.display,
				status: session.display.status
			}, session.display.identity?.memberId ?? "unavailable"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: MemberAccount_module_css_default.statusNote,
				role: "status",
				children: session.logout?.remote === "unconfirmed" ? props.t("member.logoutUnconfirmed") : session.error ? props.t(`member.error.${session.error}`) : ""
			})] });
		}
		function AccountBody({ wide, display, memberActions, useStore, actions, renderNativeActions, t, openPanel, openBusinessPanel }) {
			const { identity, availableCny } = display;
			const phoneSuffix = identity?.maskedPhone.match(/^\d{3}\*{4}(\d{4})$/)?.[1];
			const view = useStore((state) => state);
			const owner = identity?.memberId ?? null;
			const [open, setOpen] = (0, react.useState)(false);
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(false);
			const alive = (0, react.useRef)(true);
			const locked = (0, react.useRef)(false);
			const trigger = (0, react.useRef)(null);
			const popup = (0, react.useRef)(null);
			const previousPage = (0, react.useRef)(view.page);
			(0, react.useLayoutEffect)(() => {
				if (previousPage.current && !view.page) trigger.current?.focus();
				previousPage.current = view.page;
			}, [view.page]);
			const position = (0, _deepseek_ai_dsh_client_ui_primitives.useAnchoredPosition)({
				open,
				anchorRef: trigger,
				panelRef: popup,
				side: "top",
				gap: 8,
				margin: 12
			});
			(0, react.useEffect)(() => {
				alive.current = true;
				return () => {
					alive.current = false;
				};
			}, []);
			(0, react.useLayoutEffect)(() => {
				if (view.owner !== owner) actions.close();
			}, [
				owner,
				view.owner,
				actions
			]);
			(0, react.useLayoutEffect)(() => {
				if (!open) return;
				popup.current?.querySelector("button:not(:disabled)")?.focus();
				const outside = (event) => {
					if (!popup.current?.contains(event.target) && !trigger.current?.contains(event.target)) setOpen(false);
				};
				const escape = (event) => {
					if (event.key === "Escape") {
						event.stopPropagation();
						setOpen(false);
						trigger.current?.focus();
					}
				};
				document.addEventListener("pointerdown", outside);
				popup.current?.addEventListener("keydown", escape);
				const panel = popup.current;
				return () => {
					document.removeEventListener("pointerdown", outside);
					panel?.removeEventListener("keydown", escape);
				};
			}, [open]);
			function navigate(next) {
				if (!openPanel(next)) return;
				setOpen(false);
				setError(false);
			}
			async function logout() {
				const action = memberActions.logout;
				if (!identity || !action || locked.current) return;
				locked.current = true;
				setBusy(true);
				setError(false);
				try {
					await action(identity.memberId);
					if (alive.current) {
						setOpen(false);
						actions.close();
					}
				} catch {
					if (alive.current) setError(true);
				} finally {
					if (alive.current) {
						locked.current = false;
						setBusy(false);
					}
				}
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
				ref: trigger,
				type: "button",
				className: MemberAccount_module_css_default.trigger,
				"aria-label": t("member.accountMenu"),
				"aria-expanded": open,
				onClick: () => setOpen((value) => !value),
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_sidebar_client.HuizuoLogo, { size: 24 }), wide && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
					className: MemberAccount_module_css_default.triggerLabel,
					children: phoneSuffix ?? t("member.accountBrand")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronUpOutlineRegular, {})] })]
			}), (0, react_dom.createPortal)(/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.MenuSurface, {
				ref: popup,
				className: `${MemberAccount_module_css_default.popup} ${!open ? MemberAccount_module_css_default.popupClosed : ""}`,
				style: {
					...position,
					visibility: open ? "visible" : "hidden"
				},
				role: open ? "group" : void 0,
				"aria-label": open ? t("member.menuTitle") : void 0,
				onBlur: (event) => {
					if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) setOpen(false);
				},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: MemberAccount_module_css_default.identity,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_sidebar_client.HuizuoLogo, { size: 24 }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: identity?.maskedPhone ?? t("member.unknownIdentity") })]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: MemberAccount_module_css_default.balanceRow,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: MemberAccount_module_css_default.row,
							onClick: () => navigate("overview"),
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
									width: "16",
									height: "16",
									viewBox: "0 0 24 24",
									fill: "none",
									stroke: "currentColor",
									strokeWidth: "1.5",
									"aria-hidden": "true",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M4 6V4l14-2v4M4 6h15a2 2 0 0 1 2 2v12H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M21 11h-5a2 2 0 0 0 0 4h5" })]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: MemberAccount_module_css_default.label,
									children: t("member.balanceAndLedger")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", {
									className: MemberAccount_module_css_default.amount,
									children: identity && availableCny !== null ? `¥${availableCny}` : t("member.unavailable")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronRightOutlineRegular, {})
							]
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: MemberAccount_module_css_default.nativeActions,
						"aria-label": t("member.nativeActions"),
						onClick: () => setOpen(false),
						children: renderNativeActions(open)
					}),
					[
						"video",
						"characters",
						"video-cards"
					].map((id) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: MemberAccount_module_css_default.row,
						onClick: () => {
							if (openBusinessPanel(id)) {
								setOpen(false);
								setError(false);
							}
						},
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(BusinessIcon, { id }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: MemberAccount_module_css_default.label,
								children: t(`member.business.${id}`)
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronRightOutlineRegular, {})
						]
					}, id)),
					identity && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: MemberAccount_module_css_default.logoutRow,
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: MemberAccount_module_css_default.row,
							disabled: !memberActions.logout || busy,
							"aria-busy": busy,
							onClick: () => void logout(),
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
								width: "16",
								height: "16",
								viewBox: "0 0 24 24",
								fill: "none",
								stroke: "currentColor",
								strokeWidth: "1.5",
								"aria-hidden": "true",
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M10 4H4v16h6m4-13 5 5-5 5m-6-5h13" })
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: t("member.logout") })]
						})
					}),
					error && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						children: t("member.failed")
					})
				]
			}), document.body)] });
		}
		function BusinessIcon({ id }) {
			if (id === "characters") return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutlineRegular, {});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
				width: "16",
				height: "16",
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "1.5",
				"aria-hidden": "true",
				children: id === "video" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "6",
						cy: "18",
						r: "3"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "18",
						cy: "18",
						r: "3"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "m4 3 12 12M20 3 8 15" })
				] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("rect", {
					x: "3",
					y: "6",
					width: "18",
					height: "15",
					rx: "2"
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M6 3h12m-8 8 6 3-6 3Z" })] })
			});
		}
		//#endregion
		//#region src/client/MemberFee.tsx
		/** Read-only entry at the actual completed-turn slot; never a fabricated fee total. */
		/** The framework supplies viewed session and original turn-start; missing anchors stay unavailable. */
		function MemberFee({ sessionId, turn, useMembership, openTurn, closeTurn, t }) {
			const display = useMembership((state) => state.display);
			const seq = turn.start?.seq;
			(0, react.useEffect)(() => () => {
				if (seq !== void 0) closeTurn({
					sessionId,
					turnStartSeq: seq
				});
			}, [
				sessionId,
				seq,
				closeTurn
			]);
			if (display.status !== "authenticated" || !display.identity || seq === void 0) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: MemberAccount_module_css_default.fee,
				children: t("member.feeUnavailable")
			});
			const identity = {
				memberId: display.identity.memberId,
				revision: display.revision
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				className: MemberAccount_module_css_default.fee,
				type: "button",
				onClick: () => openTurn({
					sessionId,
					turnStartSeq: seq
				}, identity),
				children: t("member.turnRequests")
			});
		}
		//#endregion
		//#region src/client/member-reads.ts
		function emptyMemberReads(status = "unavailable") {
			return {
				turn: {
					status,
					error: null,
					coverage: null,
					query: null,
					attempts: [],
					requestId: null,
					ledger: {
						status,
						error: null,
						items: [],
						filters: null,
						hasMore: false,
						nextCursor: null,
						loadingMore: false
					}
				},
				recent: {
					status,
					error: null,
					items: [],
					filters: null,
					hasMore: false,
					nextCursor: null,
					loadingMore: false
				},
				ledger: {
					status,
					error: null,
					items: [],
					filters: null,
					hasMore: false,
					nextCursor: null,
					loadingMore: false
				},
				detail: {
					status,
					error: null,
					id: null,
					value: null
				},
				notifications: {
					status,
					error: null,
					value: null
				}
			};
		}
		function validDirectUsage(value) {
			if (value === void 0) return true;
			if (!value || typeof value !== "object" || Array.isArray(value)) return false;
			const usage = value;
			if (Object.keys(usage).length !== 3 || usage.source !== "local_request" || ![
				null,
				"sending",
				"unknown",
				"usage_received"
			].includes(usage.lifecycle)) return false;
			if (usage.receipt === null) return true;
			if (!usage.receipt || typeof usage.receipt !== "object" || Array.isArray(usage.receipt)) return false;
			const receipt = usage.receipt;
			return Object.keys(receipt).length === 3 && receipt.settlementStatus === "finalized" && typeof receipt.eventId === "string" && /^[a-f0-9-]{36}$/i.test(receipt.eventId) && typeof receipt.chargedCny === "string" && /^\d+(?:\.\d{1,9})?$/.test(receipt.chargedCny);
		}
		/** Preserve the Host's exact known-link coverage; unsupported kinds never become main calls. */
		function validTurnCoverage(value) {
			const old = value.coverage === "known_main_compaction_and_auto_review_requests_only";
			const oneShot = value.coverage === "known_main_compaction_auto_review_and_one_shot_requests_only";
			const search = value.coverage === "known_main_compaction_auto_review_one_shot_and_web_search_requests_only";
			if (!old && !oneShot && !search) return false;
			return Array.isArray(value.attempts) && value.attempts.every((attempt) => attempt && validDirectUsage(attempt.directUsage) && (attempt.callKind === "compaction" || [
				"main",
				"auto_review",
				...oneShot || search ? ["subagent_one_shot"] : [],
				...search ? ["web_search"] : []
			].includes(attempt.callKind) && attempt.compaction === null));
		}
		/** One instance belongs to the root membership plugin and observes its verified session mirror. */
		var MemberReads = class {
			ctx;
			session;
			source = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)(emptyMemberReads());
			epoch = 0;
			listIds = {
				ledger: 0,
				recent: 0
			};
			detailId = 0;
			noticeId = 0;
			turnId = 0;
			requestPageId = 0;
			query = {};
			member = null;
			revision = -1;
			closed = false;
			blocked = false;
			waits = /* @__PURE__ */ new Set();
			unsubscribe;
			constructor(ctx, session) {
				this.ctx = ctx;
				this.session = session;
				this.unsubscribe = session.source.subscribe(() => this.sync());
				this.sync();
			}
			sync() {
				const display = this.session.source.getSnapshot().display;
				const member = display.status === "authenticated" ? display.identity?.memberId ?? null : null;
				if (member === this.member && display.revision === this.revision) return;
				this.member = member;
				this.revision = display.revision;
				this.blocked = false;
				this.query = {};
				this.invalidate(member ? "idle" : "unavailable");
			}
			invalidate(status) {
				for (const finish of this.waits) finish();
				this.epoch++;
				this.listIds.ledger++;
				this.listIds.recent++;
				this.detailId++;
				this.noticeId++;
				this.turnId++;
				this.requestPageId++;
				this.source.set(emptyMemberReads(status));
			}
			identity() {
				this.sync();
				return !this.closed && !this.blocked && this.member ? {
					memberId: this.member,
					revision: this.revision
				} : null;
			}
			current(epoch, identity) {
				this.sync();
				return !this.closed && !this.blocked && epoch === this.epoch && identity.memberId === this.member && identity.revision === this.revision;
			}
			/** Loading is explicit on entry/refresh. Page switches do not recreate the identity authority. */
			enter(page, entryId) {
				if (!this.identity()) return;
				if (page === "ledger" && !this.source.getSnapshot().turn.query && this.source.getSnapshot().ledger.status === "idle") this.loadLedger();
				if (page === "overview" && this.source.getSnapshot().recent.status === "idle") this.loadPage("recent", {}, false);
				if (page === "overview" && this.source.getSnapshot().notifications.status === "idle") this.loadNotifications();
				if (page === "ledger" && entryId && entryId !== this.source.getSnapshot().detail.id) this.selectDetail(entryId);
			}
			/** Explicit tail/open/refresh only; the original selectors are never inferred from a tail sequence. */
			async openTurn(query, expected) {
				const identity = this.identity();
				if (!identity || identity.memberId !== expected.memberId || identity.revision !== expected.revision) return;
				const captured = {
					sessionId: query.sessionId,
					turnStartSeq: query.turnStartSeq
				};
				if (!captured.sessionId.trim() || captured.sessionId.length > 200 || !Number.isSafeInteger(captured.turnStartSeq) || captured.turnStartSeq < 0) return;
				this.closeTurn();
				const epoch = this.epoch, id = ++this.turnId;
				this.source.update((s) => {
					s.turn = {
						...emptyMemberReads("loading").turn,
						query: captured
					};
				});
				if (!this.current(epoch, identity) || id !== this.turnId) return;
				const { result, localFailure } = await this.read(() => this.ctx.remote.membership.turnRequests(captured, identity.memberId, identity.revision));
				if (!this.current(epoch, identity) || id !== this.turnId) return;
				if (!result?.ok) {
					await this.failed("turn", result, false, localFailure);
					return;
				}
				if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || !this.sameTurn(result.value.query, captured) || !validTurnCoverage(result.value) || result.value.totalCny !== null) {
					await this.failed("turn", null);
					return;
				}
				this.source.update((s) => {
					s.turn = {
						...s.turn,
						status: "ready",
						error: null,
						localFailure: void 0,
						coverage: result.value.coverage,
						attempts: result.value.attempts,
						ledger: emptyMemberReads("idle").ledger
					};
				});
			}
			refreshTurn() {
				const identity = this.identity(), query = this.source.getSnapshot().turn.query;
				return identity && query ? this.openTurn(query, identity) : Promise.resolve();
			}
			/** Closing/query replacement invalidates list, request pages and their selected detail. */
			closeTurn(query) {
				const selected = this.source.getSnapshot().turn.query;
				if (query && (!selected || !this.sameTurn(query, selected))) return;
				this.turnId++;
				this.requestPageId++;
				this.closeDetail();
				this.source.update((s) => {
					s.turn = emptyMemberReads(this.member ? "idle" : "unavailable").turn;
				});
			}
			sameTurn(a, b) {
				return a.sessionId === b.sessionId && a.turnStartSeq === b.turnStartSeq;
			}
			/** Preserve every original row/page. Repeated charge observations are neither deduplicated nor summed. */
			async loadTurnRequest(requestId, more = false) {
				const identity = this.identity(), turn = this.source.getSnapshot().turn;
				if (!identity || turn.status !== "ready" || !turn.query || !turn.attempts.some((attempt) => attempt.requestId === requestId)) return;
				const previous = turn.ledger;
				if (more && (turn.requestId !== requestId || previous.loadingMore || previous.status === "loading" || !previous.hasMore || !previous.nextCursor)) return;
				this.closeDetail();
				const query = { ...turn.query }, cursor = more ? previous.nextCursor : null, epoch = this.epoch, turnId = this.turnId, id = ++this.requestPageId;
				this.source.update((s) => {
					s.turn.requestId = requestId;
					s.turn.ledger = more ? {
						...previous,
						loadingMore: true,
						error: null,
						localFailure: void 0
					} : emptyMemberReads("loading").ledger;
				});
				if (!this.current(epoch, identity) || turnId !== this.turnId || id !== this.requestPageId) return;
				const { result, localFailure } = await this.read(() => this.ctx.remote.membership.turnRequestLedgerPage(query, requestId, cursor, identity.memberId, identity.revision));
				if (!this.current(epoch, identity) || turnId !== this.turnId || id !== this.requestPageId) return;
				if (!result?.ok) {
					await this.failed("turn", result, true, localFailure);
					return;
				}
				if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || !this.sameTurn(result.value.query, query) || result.value.requestId !== requestId) {
					await this.failed("turn", null, true);
					return;
				}
				this.source.update((s) => {
					s.turn.ledger = {
						status: "ready",
						error: null,
						filters: null,
						items: [...more ? previous.items : [], ...result.value.page.items],
						hasMore: result.value.page.hasMore,
						nextCursor: result.value.page.nextCursor,
						loadingMore: false
					};
				});
			}
			nextTurnPage() {
				const requestId = this.source.getSnapshot().turn.requestId;
				return requestId ? this.loadTurnRequest(requestId, true) : Promise.resolve();
			}
			/** Fixed query per page chain; normalized first-page filters are used on every next page. */
			async loadLedger(filters = this.query, more = false) {
				return this.loadPage("ledger", filters, more);
			}
			async loadPage(part, filters, more) {
				const identity = this.identity();
				if (!identity) return;
				const previous = this.source.getSnapshot()[part];
				if (more && (previous.loadingMore || previous.status === "loading" || !previous.hasMore || !previous.nextCursor || !previous.filters)) return;
				if (!more && part === "ledger") {
					this.query = { ...filters };
					this.closeDetail();
				}
				const query = more ? previous.filters : filters, cursor = more ? previous.nextCursor : null;
				const epoch = this.epoch, id = ++this.listIds[part];
				this.source.update((s) => {
					s[part] = more ? {
						...s[part],
						loadingMore: true,
						error: null,
						localFailure: void 0
					} : { ...emptyMemberReads("loading").ledger };
				});
				if (!this.current(epoch, identity) || id !== this.listIds[part]) return;
				const { result, localFailure } = await this.read(() => this.ctx.remote.membership.ledgerPage(query, cursor, identity.memberId, identity.revision));
				if (!this.current(epoch, identity) || id !== this.listIds[part]) return;
				if (!result?.ok) {
					await this.failed(part, result, false, localFailure);
					return;
				}
				if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision) {
					await this.failed(part, null);
					return;
				}
				if (part === "ledger") this.query = { ...result.value.filters };
				const seen = new Set(more ? previous.items.map((item) => item.id) : []);
				const items = more ? [...previous.items] : [];
				for (const item of result.value.page.items) if (!seen.has(item.id)) {
					seen.add(item.id);
					items.push(item);
				}
				this.source.update((s) => {
					s[part] = {
						status: "ready",
						error: null,
						items,
						filters: result.value.filters,
						nextCursor: result.value.page.nextCursor,
						hasMore: result.value.page.hasMore,
						loadingMore: false
					};
				});
			}
			nextPage() {
				return this.loadLedger(this.query, true);
			}
			/** A newly selected ID invalidates old details immediately, even within the same member. */
			async selectDetail(entryId) {
				const identity = this.identity();
				if (!identity) return;
				const epoch = this.epoch, id = ++this.detailId;
				this.source.update((s) => {
					s.detail = {
						status: "loading",
						error: null,
						id: entryId,
						value: null
					};
				});
				if (!this.current(epoch, identity) || id !== this.detailId) return;
				const { result, localFailure } = await this.read(() => this.ctx.remote.membership.ledgerDetail(entryId, identity.memberId, identity.revision));
				if (!this.current(epoch, identity) || id !== this.detailId) return;
				if (!result?.ok) {
					await this.failed("detail", result, false, localFailure);
					return;
				}
				if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision || result.value.detail.item.id !== entryId) {
					await this.failed("detail", null);
					return;
				}
				this.source.update((s) => {
					s.detail = {
						status: "ready",
						error: null,
						id: entryId,
						value: result.value.detail
					};
				});
			}
			closeDetail() {
				this.detailId++;
				this.source.update((s) => {
					s.detail = {
						status: this.member ? "idle" : "unavailable",
						error: null,
						id: null,
						value: null
					};
				});
			}
			/** Replace the mutable top-20 snapshot; never append a made-up notification history. */
			async loadNotifications() {
				const identity = this.identity();
				if (!identity || this.source.getSnapshot().notifications.status === "loading") return;
				const epoch = this.epoch, id = ++this.noticeId;
				this.source.update((s) => {
					s.notifications = {
						status: "loading",
						error: null,
						value: null
					};
				});
				if (!this.current(epoch, identity) || id !== this.noticeId) return;
				const { result, localFailure } = await this.read(() => this.ctx.remote.membership.notifications(identity.memberId, identity.revision));
				if (!this.current(epoch, identity) || id !== this.noticeId) return;
				if (!result?.ok) {
					await this.failed("notifications", result, false, localFailure);
					return;
				}
				if (result.value.memberId !== identity.memberId || result.value.revision !== identity.revision) {
					await this.failed("notifications", null);
					return;
				}
				this.source.update((s) => {
					s.notifications = {
						status: "ready",
						error: null,
						value: result.value.snapshot
					};
				});
			}
			/** Bound UI waiting only; never retry or assert that a remote request was cancelled. */
			read(call) {
				return new Promise((resolve) => {
					const finish = (outcome) => {
						clearTimeout(timer);
						this.waits.delete(cancelWait);
						resolve(outcome);
					};
					const cancelWait = () => finish({});
					const timer = setTimeout(() => finish({ localFailure: "wait_timeout" }), 15e3);
					this.waits.add(cancelWait);
					const callFailed = () => finish({ localFailure: "call_failed" });
					try {
						call().then((result) => finish({ result }), callFailed);
					} catch {
						callFailed();
					}
				});
			}
			async failed(part, result, requestPage = false, localFailure) {
				const reason = result === void 0 ? "MEMBERSHIP_READ_FAILED" : result === null ? "MEMBERSHIP_READ_CONTRACT_INVALID" : result.error.code === "membership/rejected" ? result.error.details.reason : "MEMBERSHIP_READ_FAILED";
				if ([
					"MEMBERSHIP_LOGIN_REQUIRED",
					"MEMBERSHIP_SESSION_CHANGED",
					"MEMBERSHIP_READ_SESSION_CHANGED",
					"MEMBERSHIP_READ_ABORTED",
					"MEMBERSHIP_CREDENTIALS_UNAVAILABLE"
				].includes(reason)) {
					this.invalidate("unavailable");
					this.blocked = true;
					this.source.update((s) => {
						for (const read of Object.values(s)) {
							read.status = "error";
							read.error = reason;
						}
					});
					const epoch = this.epoch;
					await this.session.load();
					if (epoch === this.epoch) this.blocked = false;
					return;
				}
				this.source.update((s) => {
					if (requestPage) {
						s.turn.ledger.status = "error";
						s.turn.ledger.error = reason;
						s.turn.ledger.localFailure = localFailure;
						s.turn.ledger.loadingMore = false;
					} else {
						s[part].status = "error";
						s[part].error = reason;
						s[part].localFailure = localFailure;
						if (part === "ledger" || part === "recent") s[part].loadingMore = false;
					}
				});
			}
			dispose() {
				this.closed = true;
				this.unsubscribe();
				this.invalidate("unavailable");
			}
		};
		//#endregion
		//#region src/client/register-membership.ts
		const memberPanelId = "membership";
		/** Register member UI using the existing shell and account seats.
		* @param ctx - Sidebar plugin's declared slots service context.
		*/
		function registerMembershipSlots(ctx) {
			const connection = ctx.get("connection");
			const display = new MembershipSessionDisplay(ctx, (previousOwner, nextOwner) => {
				const workspace = ctx.get("uiWorkspace");
				if (!workspace) return false;
				return workspace.rebindOwner(previousOwner, nextOwner);
			});
			ctx.provide("modelDirectoryAccess", display.directoryAccess);
			ctx.inject(["workspaces", "sessions"], (scoped) => {
				scoped.effect(() => {
					const synchronize = () => {
						const { allowed } = display.directoryAccess.getSnapshot();
						scoped.workspaces.setReadAccess(allowed);
						scoped.sessions.setReadAccess(allowed);
					};
					const unsubscribe = display.directoryAccess.subscribe(synchronize);
					synchronize();
					return () => {
						unsubscribe();
						scoped.workspaces.setReadAccess(false);
						scoped.sessions.setReadAccess(false);
					};
				}, "membership: verified list access");
			});
			ctx.inject(["uiWorkspace"], (scoped) => {
				scoped.effect(() => scoped.uiWorkspace.registerDirectoryAccess(display.directoryAccess), "membership: directory access");
			});
			ctx.inject(["modelDirectories"], (scoped) => {
				scoped.effect(() => {
					const synchronize = () => {
						const { allowed, ownerKey, generation } = display.directoryAccess.getSnapshot();
						scoped.modelDirectories.setReadAccess(allowed, ownerKey, generation);
					};
					const unsubscribe = display.directoryAccess.subscribe(synchronize);
					synchronize();
					return () => {
						unsubscribe();
						scoped.modelDirectories.setReadAccess(false, null, "disposed");
					};
				}, "membership: verified model access");
			});
			const reads = new MemberReads(ctx, display);
			const readActions = {
				enter: reads.enter.bind(reads),
				loadLedger: reads.loadLedger.bind(reads),
				nextPage: reads.nextPage.bind(reads),
				selectDetail: reads.selectDetail.bind(reads),
				closeDetail: reads.closeDetail.bind(reads),
				loadNotifications: reads.loadNotifications.bind(reads),
				refreshTurn: reads.refreshTurn.bind(reads),
				loadTurnRequest: reads.loadTurnRequest.bind(reads),
				nextTurnPage: reads.nextTurnPage.bind(reads),
				closeTurn: reads.closeTurn.bind(reads)
			};
			const memberActions = {
				recoverUsage: display.recoverUsage.bind(display),
				checkConnection: (memberId, revision) => ctx.remote.membership.checkConnection(memberId, revision),
				recheck: display.recheck.bind(display),
				cancelLogin: display.cancelLogin.bind(display),
				loginPassword: display.loginPassword.bind(display),
				requestSms: display.requestSms.bind(display),
				login: display.login.bind(display),
				refresh: display.refresh.bind(display),
				logout: display.logout.bind(display)
			};
			ctx.effect(() => {
				const disposeEvent = ctx.remote.$on("membership-session/display-updated", (event) => display.changed(event.revision, event));
				const disposeReset = ctx.on("connection/reset", () => display.reset());
				const disposeConnection = connection.state.subscribe(() => {
					if (connection.state.getSnapshot() !== "connected") display.disconnect();
				});
				display.load();
				return () => {
					disposeEvent();
					disposeReset();
					disposeConnection();
					reads.dispose();
					display.dispose();
				};
			}, "membership: safe Host display");
			const handle = createMembershipViewStore();
			const instance = handle.create();
			const store = {
				...handle,
				create: () => instance
			};
			ctx.slots.inject("conversation.chat.turnTail", () => ctx.slots.register({
				name: "conversation.chat.turnTail",
				id: "membership.turn-requests",
				locale: "membership",
				inject: (sessionId) => ({
					hooks: { membership: display.source },
					closeTurn: readActions.closeTurn,
					openTurn: (query, identity) => {
						const current = display.source.getSnapshot().display;
						if (query.sessionId !== sessionId || current.status !== "authenticated" || current.identity?.memberId !== identity.memberId || current.revision !== identity.revision) return;
						const navigation = ctx.layout.beginNavigation();
						if (navigation === null) return;
						reads.openTurn(query, identity);
						const selected = reads.source.getSnapshot().turn;
						if (selected.status !== "loading" || selected.query?.sessionId !== sessionId || selected.query?.turnStartSeq !== query.turnStartSeq) return;
						instance.actions.open("ledger", identity.memberId);
						ctx.layout.selectPanel(memberPanelId, navigation);
					}
				})
			}, MemberFee));
			ctx.slots.inject("shell.access", () => ctx.slots.register({
				name: "shell.access",
				locale: "membership",
				inject: () => ({
					hooks: { membership: display.source },
					memberActions
				})
			}, MemberAccess));
			ctx.slots.inject("sidebar.account", () => ctx.slots.register({
				name: "sidebar.account",
				locale: "membership",
				store,
				inject: () => ({
					hooks: { membership: display.source },
					memberActions,
					openPanel: (page) => {
						const navigation = ctx.layout.beginNavigation();
						if (navigation === null) return false;
						reads.closeTurn();
						instance.actions.open(page, display.source.getSnapshot().display.identity?.memberId ?? null);
						return ctx.layout.selectPanel(memberPanelId, navigation);
					},
					openBusinessPanel: (id) => ctx.layout.selectPanel(id)
				})
			}, MemberAccount));
			ctx.slots.inject("main", () => ctx.slots.register({
				name: "main",
				key: "membership",
				locale: "membership",
				store,
				inject: () => ({
					hooks: {
						membership: display.source,
						memberReads: reads.source
					},
					memberActions,
					readActions,
					closePanel: () => {
						const navigation = ctx.layout.beginNavigation();
						if (navigation === null) return;
						reads.closeTurn();
						instance.actions.close();
						ctx.layout.selectPanel(null, navigation);
					}
				})
			}, MemberSurface));
			ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.register({
				name: "sidebar.brand.mark",
				priority: -10
			}, MemberBrandMark));
			ctx.slots.inject("sidebar.brand.name", () => ctx.slots.register({
				name: "sidebar.brand.name",
				priority: -10,
				locale: "membership"
			}, MemberBrandName));
		}
		//#endregion
		//#region src/client/locales.ts
		/** `membership` namespace dictionaries for shell controls and global panels. */
		/** Simplified Chinese dictionary (the key-set source of truth). */
		const zh = {
			"member.billingRefresh.refreshing": "正在刷新已确认余额与账单；不会重新调用模型。",
			"member.billingRefresh.failed": "余额刷新未完成，保留上次确认的余额；请重新读取账户，勿重复生成。",
			"member.priorLogout.explanation": "上次会话的服务端退出尚未确认。继续会保留这条未确认记录，并重新验证你的账号密码；这不代表旧会话已退出。",
			"member.priorLogout.confirm": "保留记录并重新认证",
			"member.priorLogout.ready": "已确认保留记录。请重新输入账号密码并点击登录；确认本身不会提交登录。",
			"member.directUsage.finalized": "本请求已结算",
			"member.directUsage.received": "用量已记录，费用确认中；请勿再次生成",
			"member.directUsage.sending": "调用中，完成后按实际用量计费",
			"member.directUsage.unknown": "执行结果未知，费用待核对；不代表免费",
			"member.usageRecovery.action": "尝试补报用量",
			"member.usageRecovery.hint": "仅尝试补报已记录的用量，不重新执行任务；结算状态请查看原请求的账务记录。",
			"member.usageRecovery.pending": "正在尝试补报用量…",
			"member.usageRecovery.attempted": "已尝试补报，请查看原请求的账务记录确认结算状态。",
			"member.usageRecovery.timeout": "界面等待已超时，补报结果仍未确认，不会自动重试。请求未返回前不能再次提交；请查看原请求的账务记录。",
			"member.usageRecovery.loginRequired": "请先确认当前会员身份，再尝试补报用量。",
			"member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE": "当前组件暂不支持补报用量。",
			"member.error.MEMBERSHIP_USAGE_RECOVERY_FAILED": "本次补报未能确认结果，请查看原请求的账务记录。",
			"member.cancel.action": "取消本次登录",
			"member.cancel.requesting": "正在请求取消…",
			"member.cancel.requested": "取消请求已受理，正在等待本次登录安全收尾。",
			"member.cancel.settled": "本次登录已有结果，正在核实。",
			"member.cancel.unknown": "暂无法确认是否已取消。请检查本次登录结果。",
			"member.cancel.cleanup_pending": "正在完成此前账号退出，暂不能取消，请检查本次登录结果。",
			"member.cancel.commit_started": "已进入提交阶段，暂不能取消，请检查本次登录结果。",
			"member.cancel.unsupported": "当前组件暂不支持取消登录，可继续检查本次登录结果。",
			"member.cancel.closeHint": "关闭窗口不会撤销正在处理的登录。",
			"member.cancel.remoteHint": "本次取消仅停止本机登录，无法确认服务端是否仍保留本次会话。",
			"member.error.MEMBERSHIP_LOGIN_CANCELLED": "已取消本次登录；此前退出的账号不会自动恢复",
			"member.connection.title": "会员连接检查",
			"member.detailRetry": "重新读取这条账单",
			"member.connection.login": "会员登录状态已失效，请通过会员入口登录。",
			"member.connection.changed": "会员身份或会话已变化，本次检查结果未应用。",
			"member.connection.check": "重新检查连接",
			"member.connection.cancel": "取消等待",
			"member.connection.hint": "只检查身份、钱包和账户连接，不重发任务；原业务结果与费用仍按原记录核实。",
			"member.connection.loginRequired": "请先通过会员入口确认当前身份；检查不会自动登录。",
			"member.connection.checking": "正在检查会员连接…",
			"member.connection.failed": "本次检查未完成，请稍后重新检查。原任务未重发。",
			"member.connection.cancelled": "已停止等待检查结果，原任务未重发。",
			"member.connection.results": "本次检查结果",
			"member.connection.identity": "登录身份",
			"member.connection.wallet": "钱包连接",
			"member.connection.accountState": "账户状态",
			"member.connection.verified": "检查通过",
			"member.connection.not_run": "未执行",
			"member.connection.reason.MEMBERSHIP_LOGIN_REQUIRED": "登录状态失效，请通过会员入口登录。",
			"member.connection.reason.MEMBERSHIP_LOGIN_DENIED": "当前账户不能登录，请联系管理员。",
			"member.connection.reason.MEMBERSHIP_READ_FAILED": "暂时无法读取会员服务。",
			"member.connection.reason.MEMBERSHIP_READ_CONTRACT_INVALID": "服务响应不完整或格式异常。",
			"member.connection.reason.MEMBERSHIP_READ_TIMEOUT": "检查超时。",
			"member.connection.failedResult": "检查失败",
			"member.entry.switchPending": "账号已变更，正在等待工作区安全切换。原账号草稿已保留。",
			"member.entry.goLogin": "去登录",
			"member.entry.newTask": "新会话",
			"member.entry.workspaces": "工作区",
			"member.entry.workspaceAfterLogin": "登录后显示工作区",
			"member.entry.headline": "会剪辑，会短剧，会发布",
			"member.entry.workbench": "AI 工作台",
			"member.entry.composer": "登录后即可开始对话",
			"member.entry.attachment": "添加附件",
			"member.entry.send": "发送",
			"member.entry.loginHint": "请先登录或注册汇作AI账号",
			"member.entry.restoring": "正在恢复登录状态，请稍候…",
			"member.entry.connectionUnknown": "暂时无法确认会员身份。可重新读取本机状态，需要登录时请使用会员入口。",
			"member.entry.welcome": "欢迎使用汇作AI",
			"member.entry.subtitle": "登录后开始使用AI工作台",
			"member.entry.close": "关闭登录窗口",
			"member.entry.accountAccess": "账号登录与注册",
			"member.entry.login": "登录",
			"member.entry.register": "注册",
			"member.entry.registrationUnavailable": "当前暂未开放手机号注册，请联系管理员创建账号或在短信服务开通后重试。",
			"member.entry.existingLogin": "使用已有账号登录",
			"member.entry.phoneRegion": "中国大陆区号 +86",
			"member.entry.phonePlaceholder": "请输入手机号",
			"member.entry.passwordPlaceholder": "请输入密码",
			"member.entry.hidePassword": "隐藏密码",
			"member.entry.showPassword": "显示密码",
			"member.entry.agreement": "我已阅读并同意",
			"member.entry.terms": "用户协议",
			"member.entry.legalUnavailable": "协议正文暂未接入，请联系汇作AI支持获取正式文本。",
			"member.turnRequests": "本轮已关联请求",
			"member.turnCoverage": "仅展示已记录的主请求及归属本轮的自动压缩、自动评审请求；不涵盖全部尝试、其他辅助调用或子任务，整轮总费用未知。",
			"member.noLinkedRequests": "尚无已知关联请求，不代表本轮免费。",
			"member.callKind.main": "主请求",
			"member.callKind.compaction": "自动压缩",
			"member.callKind.auto_review": "自动评审",
			"member.callKind.subagent_one_shot": "子任务调用",
			"member.callKind.web_search": "联网搜索",
			"member.turnCoverageWithWebSearch": "仅展示已记录的主请求、归属本轮的自动压缩、自动评审、直接子任务及联网搜索调用；仍不涵盖所有子任务与辅助调用，整轮总费用未知。",
			"member.turnCoverageWithOneShot": "仅展示已记录的主请求、归属本轮的自动压缩、自动评审及直接子任务调用；仍不涵盖所有子任务与辅助调用，整轮总费用未知。",
			"member.viewRequestLedger": "查看请求账单",
			"member.requestRowsNote": "保留原始冻结、解冻及扣费记录。同一用量费用可能出现在多行，请勿相加；点击所需记录查看详情。",
			"member.requestRowsPartial": "尚有后续记录，当前页面不能确定唯一扣费记录。",
			"member.requestDebitMissing": "当前未找到扣费记录，不代表零费用。",
			"member.requestDebitAmbiguous": "存在多条扣费记录，无法自动确定唯一入口；请分别核对详情。",
			"member.requestRowsCurrent": "已读至当前已记录结果末尾，不代表整轮费用完整或全部结算。",
			"member.unknown": "未知",
			"member.readFailure.wait_timeout": "界面等待 15 秒已到期，尚未取得读取结果；这不代表服务端超时或操作已取消。",
			"member.readFailure.call_failed": "本次读取调用未能正常返回；具体原因和 HTTP 状态尚未取得。",
			"member.readLoading": "正在加载…",
			"member.readUnavailable": "会员记录尚未取得，请查看本页身份与服务状态。",
			"member.readRefresh": "刷新",
			"member.applyFilters": "应用筛选",
			"member.pageSnapshotNote": "分页读取实时账本；翻页期间新增记录可能改变结果。",
			"member.movement": "钱包变动",
			"member.charge": "用量费用",
			"member.entryCompleted": "已完成",
			"member.entryPending": "处理中",
			"member.direction.credit": "入账",
			"member.direction.debit": "出账",
			"member.direction.zero": "零变动",
			"member.settlement.finalized": "已结算",
			"member.settlement.pending": "费用待核",
			"member.settlement.unknown": "结算未知",
			"member.settlement.not_applicable": "不适用",
			"member.associationConflict": "关联信息冲突，请核对请求与用量证据。",
			"member.association": "关联状态",
			"member.association.matched": "已匹配",
			"member.association.conflict": "冲突",
			"member.association.unknown": "未知",
			"member.association.not_applicable": "不适用",
			"member.referenceNo": "业务参考号",
			"member.requestEvidence": "请求证据",
			"member.authorizationId": "授权编号",
			"member.authorizationRequestId": "授权请求编号（本次尝试）",
			"member.parentTask": "父任务编号",
			"member.notRecorded": "未记录",
			"member.model": "模型",
			"member.provider": "供应方",
			"member.usageAuthority": "用量来源权限",
			"member.createdAt": "创建时间",
			"member.sendingAt": "发送时间",
			"member.usageReceivedAt": "用量接收时间",
			"member.settledAt": "结算时间",
			"member.expiresAt": "过期时间",
			"member.usageEvidence": "用量证据",
			"member.invalidReceipt": "用量回执无效，未显示为零。",
			"member.source": "来源",
			"member.usageSource.usage_event": "用量事件",
			"member.usageSource.trusted_receipt": "可信回执",
			"member.usageEventId": "用量事件编号",
			"member.usageRequestId": "用量请求编号（本次尝试）",
			"member.promptTokens": "输入 Token",
			"member.completionTokens": "输出 Token",
			"member.cacheHitTokens": "缓存命中 Token",
			"member.cacheMissTokens": "缓存未命中 Token",
			"member.reason": "原因",
			"member.storedPricing": "已存定价快照",
			"member.pricingProvenance": "快照来自原始记录或历史回填，不代表完整的原始不可变凭证。",
			"member.pricingVersion": "定价版本",
			"member.multiplier": "倍率",
			"member.currency": "货币",
			"member.unit": "单位",
			"member.snapshotHash": "快照哈希",
			"member.inputHitRate": "输入缓存命中单价（纳元/百万 Token）",
			"member.inputMissRate": "输入缓存未命中单价（纳元/百万 Token）",
			"member.outputRate": "输出单价（纳元/百万 Token）",
			"member.cumulativeReconciliation": "此处为当前累计核账记录，不能视为本次请求的价格或用量。",
			"member.usageDate": "用量日期",
			"member.openNotificationsNote": "当前最多20条未解决通知；内容可能更新，此处不是通知历史。",
			"member.availableAtStop": "停止时可用余额",
			"member.requiredAmount": "所需金额",
			"member.availableAtRequest": "请求时可用余额",
			"member.ledgerType.all": "全部类型",
			"member.ledgerType.topup": "充值",
			"member.ledgerType.manual_topup": "人工入账",
			"member.ledgerType.realtime_debit": "实时扣减",
			"member.ledgerType.freeze": "预留",
			"member.ledgerType.freeze_release": "释放预留",
			"member.ledgerType.official_reconciliation_charge": "核账补扣",
			"member.ledgerType.official_reconciliation_refund": "核账退款",
			"member.ledgerType.refund": "退款",
			"member.ledgerType.void": "作废",
			"member.ledgerType.other": "其他",
			"member.error.MEMBERSHIP_LOGIN_REQUIRED": "请先登录会员账户。",
			"member.error.MEMBERSHIP_READ_SESSION_CHANGED": "会员会话已变化，身份确认后请重新查询。",
			"member.error.MEMBERSHIP_READ_ABORTED": "查询已中止，身份确认后请重新查询。",
			"member.error.MEMBERSHIP_LEDGER_QUERY_INVALID": "筛选条件无效，请检查日期和类型。",
			"member.error.MEMBERSHIP_LEDGER_CURSOR_INVALID": "分页信息无效，请刷新账本。",
			"member.error.MEMBERSHIP_LEDGER_ID_INVALID": "账单编号无效。",
			"member.error.MEMBERSHIP_READ_CONTRACT_INVALID": "服务返回的查询结果不完整或格式异常，未应用。请稍后重新读取。",
			"member.error.MEMBERSHIP_READ_FAILED": "本次读取未完成。可重新读取原记录；不会重发业务或改动账单。",
			"member.error.LEDGER_ENTRY_NOT_FOUND": "该账单不存在或不可访问。",
			"member.error.INVALID_LEDGER_CURSOR": "分页信息无效，请刷新账本。",
			"member.error.INVALID_LEDGER_QUERY": "筛选条件无效，请检查日期和类型。",
			"member.error.INVALID_LEDGER_ID": "账单编号无效。",
			"member.paymentUnavailable": "当前客户端尚不能提交充值订单。",
			"member.accountMenu": "账户菜单",
			"member.unknownIdentity": "身份待接入",
			"member.menuTitle": "会员账户操作",
			"member.balance": "余额",
			"member.balanceAndLedger": "余额",
			"member.accountBrand": "汇作AI账户",
			"member.business.video": "视频剪辑",
			"member.business.characters": "短剧角色",
			"member.business.video-cards": "视频卡片",
			"member.browserExtension": "浏览器扩展",
			"member.goLogin": "去登录",
			"member.refresh": "刷新余额",
			"member.unavailable": "待接入",
			"member.overview": "总览",
			"member.ledger": "账单",
			"member.topup": "充值",
			"member.account": "账号",
			"member.help": "帮助",
			"member.logout": "退出登录",
			"member.close": "关闭会员中心",
			"member.center": "会员中心",
			"member.notWired": "会员身份与服务尚未接入，当前无法查询或修改账户。",
			"member.noLedger": "账单服务尚未接入，不能确认是否有记录。",
			"member.topupBlocked": "充值权限尚未确认，暂不可提交。",
			"member.submit": "提交充值",
			"member.messages": "会员消息",
			"member.messagesUnavailable": "消息服务尚未接入。",
			"member.helpText": "账户、余额和账单以会员服务返回结果为准。请保留请求编号以便核查。",
			"member.failed": "操作未完成，请稍后重试。",
			"member.busy": "处理中",
			"member.pending": "费用待核",
			"member.settled": "已结算",
			"member.feeUnavailable": "费用未接入",
			"member.event": "账单事件",
			"member.memberId": "会员编号",
			"member.phone": "手机号",
			"member.nativeActions": "设置与浏览器扩展",
			"member.brand": "汇作AI",
			"member.navigation": "会员导航",
			"member.back": "返回工作区",
			"member.installExtension": "安装浏览器扩展",
			"member.extensionUnavailable": "当前桌面版本不支持此安装入口，请使用支持此功能的汇作AI版本。",
			"member.extensionFailed": "未能打开扩展安装指引，请稍后重试。",
			"member.extensionPending": "扩展文件已准备，请在 Chrome 扩展页面开启开发者模式并选择“加载已解压的扩展程序”，然后选取已打开的扩展目录；连接状态尚未验证",
			"member.extensionChromeMissing": "扩展文件已准备，但未找到 Chrome；安装 Chrome 后重新打开此指引，仍需手动加载扩展",
			"member.extensionOpenFailed": "扩展文件已准备，但未能打开完整安装指引；请重试打开，仍需手动加载扩展",
			"member.extensionChromeMissingOpenFailed": "扩展文件已准备，但未找到 Chrome，也未能打开安装指引；请安装 Chrome 后重试，仍需手动加载扩展",
			"member.sessionReason.login_required": "尚未登录，请登录后查询会员信息。",
			"member.sessionReason.session_expired": "会员会话已到期，请重新登录。",
			"member.retryIdentity": "重试身份验证",
			"member.membershipInactive": "当前会员账户受限，请联系服务方。",
			"member.nextAction.top_up": "账户需要充值；请查看充值状态，当前客户端尚不能提交订单。",
			"member.nextAction.contact_support": "请联系支持处理账户状态。",
			"member.nextAction.await_service": "请等待会员服务开通或联系服务方，无需反复登录或充值。",
			"member.nextAction.await_admin_key_binding": "请联系管理员处理服务配置，无需提供个人供应商密钥。",
			"member.topupEligibilityUnknown": "充值资格尚未确认。",
			"member.topupNotAllowed": "当前账户暂不可充值。",
			"member.topupReason.ACCOUNT_RESTRICTED": "账户受限，暂不可充值。",
			"member.topupReason.SERVICE_NOT_READY": "会员服务尚未就绪，暂不可充值。",
			"member.topupReason.PAYMENT_NOT_ENABLED": "支付尚未启用，暂不可充值。",
			"member.serviceAccess": "会员服务与支付状态",
			"member.serviceAccessText": "服务开通、账户资格和充值支付各有独立状态。等待开通或账户受限时请联系服务方；当前客户端不能提交充值订单。使用汇作AI业务功能需要先登录。登录后，本地工作区、BYOK和用户自付方舟不要求会员充值或会员模型服务开通；会员模型调用仍按对应服务的资格和额度执行。",
			"member.memberAccount": "会员账户",
			"member.statusUnknown": "账户状态待确认",
			"member.billingPlanUnknown": "当前计费方案：待确认",
			"member.billingRules": "查看计费规则",
			"member.walletOverview": "钱包概览",
			"member.available": "可用余额",
			"member.availableNote": "可用于新任务，以服务端授权为准",
			"member.goTopup": "查看充值状态",
			"member.reserved": "历史调用冻结款 / 退款保留款",
			"member.reservedNote": "保留原有冻结事实；新政策调用不新增冻结，退款保留不受影响",
			"member.monthSettled": "本月已结算",
			"member.monthNote": "按本月入账统计，含核账调整",
			"member.pendingFee": "待核费用",
			"member.pendingUnknown": "尚未取得",
			"member.pendingNote": "用量待确认，不计为零",
			"member.serverPending": "服务端待处理笔数：",
			"member.recentLedger": "最近账单",
			"member.allLedger": "全部账单",
			"member.reserveWarning": "冻结不是扣款，零冻结也不代表免费。实际费用以已结算账单为准，待确认费用不计为零。",
			"member.feeNote": "计费说明",
			"member.more": "查看详情",
			"member.feeExplanation": "新零预留政策按授权时的价格和真实用量实扣。历史调用仍按原规则结清；费用未知时保留待核对状态，不重新生成。",
			"member.todayDebit": "今日实时扣减",
			"member.monthTopup": "本月充值",
			"member.reconciliation": "官方核账",
			"member.adjustment": "核账调整",
			"member.all": "查看全部",
			"member.viewLedger": "查看账务",
			"member.noMessages": "暂无会员消息。",
			"member.taskService": "任务 / 服务",
			"member.beijingTime": "北京时间",
			"member.amount": "金额",
			"member.status": "状态",
			"member.noRecords": "当前筛选条件下暂无账务记录。",
			"member.accountTopup": "账户充值",
			"member.topupAmount": "充值金额",
			"member.custom": "自定义",
			"member.customAmount": "自定义金额（元）",
			"member.paymentMethod": "支付方式",
			"member.alipay": "支付宝",
			"member.officialPayment": "官方支付页",
			"member.pay": "去支付",
			"member.paymentNote": "充值入口接通后，付款与到账仍须以服务端确认结果为准。",
			"member.topupHistory": "充值记录",
			"member.refreshOrders": "刷新订单",
			"member.orders": "订单记录",
			"member.orderUnavailable": "订单服务尚未接入，记录待确认。",
			"member.manualHistory": "人工入账历史",
			"member.balanceDetails": "余额明细",
			"member.ledgerRange": "默认查看近30天，时间按北京时间。",
			"member.startDate": "开始日期",
			"member.endDate": "结束日期",
			"member.type": "类型",
			"member.allTypes": "全部类型",
			"member.allStatus": "全部状态",
			"member.loadMore": "加载更多",
			"member.accountInfo": "账户信息",
			"member.registered": "注册时间",
			"member.terms": "服务协议",
			"member.privacy": "隐私政策",
			"member.device": "当前设备",
			"member.changePassword": "修改密码",
			"member.passwordNote": "当前版本暂不支持在 App 内修改密码。",
			"member.currentPassword": "当前密码",
			"member.newPassword": "新密码",
			"member.confirmPassword": "确认新密码",
			"member.savePassword": "保存新密码",
			"member.helpTitle": "帮助与计费说明",
			"member.authorization": "预授权",
			"member.authorizationText": "采用 actual-charge-no-hold-v1 的新请求不冻结模型调用资金，不设未结15笔或供应商风险¥4门槛。账户有效且发起及首次发送时余额大于0才可调用；旧授权保留原计费模式。服务端未确认新政策时不降级发送。",
			"member.usage": "实时 Usage",
			"member.usageText": "实时用量在服务端收到可核验的用量事件后写入钱包和账本；前端返回页不会入账。",
			"member.reconciliationHelp": "官方核账",
			"member.reconciliationHelpText": "官方 Usage 用于核对，新政策不按日汇总差额再次自动扣款。无法归属的差额保持待核对，历史记录不覆盖。",
			"member.lowBalance": "余额不足",
			"member.lowBalanceText": "余额到0或为负时暂停新的付费发送；已发送请求仍按真实用量结算，余额可能为负。充值沿原规则先覆盖欠款，转正且其他限制解除后恢复。",
			"member.support": "联系客服",
			"member.supportText": "当前页面暂无可复制的支持参考号。请勿发送官方 Key、密码、Cookie 或支付凭据。",
			"member.copyReference": "复制支持参考号",
			"member.ledgerDetail": "账单详情",
			"member.closeDetail": "关闭详情",
			"member.reference": "参考号",
			"member.description": "说明",
			"member.afterBalance": "余额后值",
			"member.login": "会员登录",
			"member.password": "密码",
			"member.existingPasswordLogin": "使用已有会员手机号和密码登录。",
			"member.smsRecoveryUnavailable": "短信注册和找回密码尚未开放；已有密码会员可直接登录。",
			"member.memberAccessRestricted": "当前会员调用受限，请查看账户提示。本地功能和其他模型不受此状态限制。",
			"member.error.MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE": "密码登录接口尚未就绪，请稍后重试；这不表示密码错误。",
			"member.sendCode": "发送验证码",
			"member.smsCode": "短信验证码",
			"member.codeSent": "验证码已发送，有效截止（北京时间）：",
			"member.logoutUnconfirmed": "已在本机退出，服务端撤销尚未确认。",
			"member.session.unavailable": "当前客户端尚未取得会员连接状态，登录和账户查询暂不可用。",
			"member.session.verifying": "正在验证会员身份…",
			"member.session.signed_out": "未登录或会话已失效，请重新登录。",
			"member.session.error": "会员身份验证未完成。重新读取状态不会自动登录或重发任务。",
			"member.session.authenticated": "会员身份已验证。",
			"member.state.active": "账户正常",
			"member.state.balance_paused": "余额限制，会员新调用已暂停",
			"member.state.service_opening": "服务尚未开通",
			"member.state.manual_frozen": "账户已被人工限制",
			"member.state.disabled": "账户已禁用",
			"member.state.freeze_reason_unknown": "账户冻结原因待确认",
			"member.logout.revoked": "已退出，服务端会话已撤销。",
			"member.logout.unconfirmed": "已在本机退出，服务端撤销尚未确认。",
			"member.logout.not_requested": "已在本机退出，无有效服务端会话可撤销。",
			"member.error.MEMBERSHIP_CREDENTIALS_UNAVAILABLE": "会员服务尚不可用，请稍后重试。",
			"member.error.MEMBERSHIP_SESSION_CHANGED": "会员身份已变化，请重新操作。",
			"member.error.MEMBERSHIP_PHONE_INVALID": "请输入有效的11位手机号。",
			"member.error.MEMBERSHIP_LOGIN_INPUT_INVALID": "请检查手机号和登录信息。",
			"member.error.MEMBERSHIP_SMS_UNAVAILABLE": "验证码未发送成功，请稍后重试。",
			"member.recheckIdentity": "重新读取状态",
			"member.checkOperation": "检查上次操作结果",
			"member.recovery.operation_checking": "正在检查上次操作结果，不会重新提交。",
			"member.recovery.operation_unrecoverable": "缺少可查询的操作记录，无法确认上次结果。读取当前状态不能恢复该操作；登录与退出已暂停。",
			"member.recovery.checking": "正在读取账号状态。",
			"member.recovery.operation_pending": "请求结果尚未确认。可检查上次操作结果；检查不会重新提交，登录与退出暂不可用。",
			"member.recovery.operation_unconfirmed": "仍无法确认上次操作结果。重复检查不保证恢复；请勿再次登录或退出。",
			"member.recovery.display_unavailable": "账号状态暂无法确认，请重新读取状态。",
			"member.recovery.owner_verifying": "账号服务仍在核验，请稍后重新读取状态。",
			"member.recovery.component_unavailable": "安全恢复能力未就绪，操作尚未发送。请检查状态或更新客户端。",
			"member.error.MEMBERSHIP_SESSION_UNAVAILABLE": "会员操作或状态尚未确认，请重新读取状态。",
			"member.error.MEMBERSHIP_LOGIN_CREDENTIALS_INVALID": "会员账号或密码未通过验证，请核对最新密码。",
			"member.error.MEMBERSHIP_PASSWORD_SETUP_REQUIRED": "会员账号尚未设置密码，请先设置密码后再登录。",
			"member.error.MEMBERSHIP_LOGIN_DENIED": "账户暂不允许登录，请联系客服。",
			"member.error.MEMBERSHIP_LOGOUT_UNCONFIRMED": "旧会话撤销尚未确认，暂未切换账户。",
			"member.error.MEMBERSHIP_SESSION_EXPIRED": "会话已失效，请重新登录。",
			"member.error.MEMBERSHIP_CREDENTIAL_INVALID": "保存的登录凭据无效，请重新登录。"
		};
		/** English dictionary, checked complete against the zh key set. */
		const en = {
			"member.billingRefresh.refreshing": "Refreshing confirmed wallet and ledger data without calling the model again.",
			"member.billingRefresh.failed": "Wallet refresh failed; the last confirmed balance remains visible. Recheck the account; do not generate again.",
			"member.priorLogout.explanation": "The previous session's server sign-out is unconfirmed. Continuing preserves that record and verifies your account and password again; it does not confirm that the old session has ended.",
			"member.priorLogout.confirm": "Keep record and authenticate again",
			"member.priorLogout.ready": "Record preservation confirmed. Enter your account and password, then click Log in. Confirmation does not submit a login.",
			"member.directUsage.finalized": "Settled for this request",
			"member.directUsage.received": "Usage recorded; cost confirmation pending. Do not generate again.",
			"member.directUsage.sending": "Call in progress; charged on actual usage after completion",
			"member.directUsage.unknown": "Execution outcome unknown; cost pending verification, not free",
			"member.usageRecovery.action": "Try reporting usage",
			"member.usageRecovery.hint": "Only attempt to report recorded usage; tasks are not run again. Check the original request’s ledger for settlement.",
			"member.usageRecovery.pending": "Attempting to report usage…",
			"member.usageRecovery.attempted": "Reporting was attempted. Check the original request’s ledger to confirm settlement.",
			"member.usageRecovery.timeout": "The interface wait expired; the reporting result is still unconfirmed. No automatic retry will run. Another submission is blocked until the request returns; check the original request’s ledger.",
			"member.usageRecovery.loginRequired": "Confirm your current member identity before reporting usage.",
			"member.error.MEMBERSHIP_USAGE_RECOVERY_UNAVAILABLE": "Usage reporting recovery is unavailable in this component.",
			"member.error.MEMBERSHIP_USAGE_RECOVERY_FAILED": "The result of this reporting attempt is unconfirmed. Check the original request’s ledger.",
			"member.cancel.action": "Cancel this login",
			"member.cancel.requesting": "Requesting cancellation…",
			"member.cancel.requested": "Cancellation requested. Waiting for this login attempt to finish safely.",
			"member.cancel.settled": "This login has a result. Checking it now.",
			"member.cancel.unknown": "Cancellation could not be confirmed. Check this login result.",
			"member.cancel.cleanup_pending": "The previous account is still signing out. Cancellation is not available yet; check this login result.",
			"member.cancel.commit_started": "Login is being committed and cannot be cancelled. Check this login result.",
			"member.cancel.unsupported": "This component does not support cancelling login. You can still check this login result.",
			"member.cancel.closeHint": "Closing this window does not cancel a login in progress.",
			"member.cancel.remoteHint": "Cancellation only stops this local login attempt. The server may still retain this session.",
			"member.error.MEMBERSHIP_LOGIN_CANCELLED": "This login was cancelled. The previously signed-out account will not be restored automatically.",
			"member.connection.title": "Membership connection check",
			"member.detailRetry": "Read this ledger entry again",
			"member.connection.login": "The membership session has expired. Sign in through the member entry.",
			"member.connection.changed": "The member identity or session changed. This check result was not applied.",
			"member.connection.check": "Check connection again",
			"member.connection.cancel": "Stop waiting",
			"member.connection.hint": "Checks identity, wallet and account connection only. It does not resend tasks or resolve their outcomes or fees.",
			"member.connection.loginRequired": "Confirm your identity through the member entry first. This check never signs you in.",
			"member.connection.checking": "Checking membership connection…",
			"member.connection.failed": "This check did not complete. Check again later. The task was not resent.",
			"member.connection.cancelled": "Stopped waiting for the check result. The task was not resent.",
			"member.connection.results": "Results of this check",
			"member.connection.identity": "Identity",
			"member.connection.wallet": "Wallet connection",
			"member.connection.accountState": "Account state",
			"member.connection.verified": "Verified",
			"member.connection.not_run": "Not run",
			"member.connection.reason.MEMBERSHIP_LOGIN_REQUIRED": "The session is no longer valid. Sign in through the member entry.",
			"member.connection.reason.MEMBERSHIP_LOGIN_DENIED": "This account cannot sign in. Contact your administrator.",
			"member.connection.reason.MEMBERSHIP_READ_FAILED": "The membership service could not be read.",
			"member.connection.reason.MEMBERSHIP_READ_CONTRACT_INVALID": "The service response is incomplete or invalid.",
			"member.connection.reason.MEMBERSHIP_READ_TIMEOUT": "The check timed out.",
			"member.connection.failedResult": "Failed",
			"member.entry.switchPending": "Account changed. Waiting for a safe workspace switch. Previous drafts are retained.",
			"member.entry.goLogin": "Sign in",
			"member.entry.newTask": "New conversation",
			"member.entry.workspaces": "Workspaces",
			"member.entry.workspaceAfterLogin": "Workspaces appear after sign-in",
			"member.entry.headline": "Expert models, ready to use",
			"member.entry.workbench": "AI workspace",
			"member.entry.composer": "Sign in to start a conversation",
			"member.entry.attachment": "Add attachment",
			"member.entry.send": "Send",
			"member.entry.loginHint": "Sign in or register a 汇作AI account first",
			"member.entry.restoring": "Restoring your session…",
			"member.entry.connectionUnknown": "Your membership identity is unconfirmed. Read the local status again, or sign in through the member entry.",
			"member.entry.welcome": "Welcome to 汇作AI",
			"member.entry.subtitle": "Sign in to start using your AI workspace",
			"member.entry.close": "Close sign-in window",
			"member.entry.accountAccess": "Account sign-in and registration",
			"member.entry.login": "Sign in",
			"member.entry.register": "Register",
			"member.entry.registrationUnavailable": "Phone number registration is currently unavailable. Please contact an administrator to create an account, or try again after SMS service is enabled.",
			"member.entry.existingLogin": "Sign in with an existing account",
			"member.entry.phoneRegion": "Mainland China calling code +86",
			"member.entry.phonePlaceholder": "Enter phone number",
			"member.entry.passwordPlaceholder": "Enter password",
			"member.entry.hidePassword": "Hide password",
			"member.entry.showPassword": "Show password",
			"member.entry.agreement": "I have read and agree to",
			"member.entry.terms": "Terms of service",
			"member.entry.legalUnavailable": "The agreement text is not connected yet. Contact 汇作AI support for the official text.",
			"member.turnRequests": "Linked requests for this turn",
			"member.turnCoverage": "Only recorded main requests, automatic compaction and automatic review requests owned by this turn are shown. Other attempts, auxiliary calls and child tasks may be absent; the full turn cost is unknown.",
			"member.noLinkedRequests": "No known linked requests. This does not mean the turn was free.",
			"member.callKind.main": "Main request",
			"member.callKind.compaction": "Automatic compaction",
			"member.callKind.auto_review": "Automatic review",
			"member.callKind.subagent_one_shot": "Subtask call",
			"member.callKind.web_search": "Web search",
			"member.turnCoverageWithWebSearch": "Only recorded main requests, automatic compaction, automatic review, direct subtask and web search calls owned by this turn are shown. Other subtask and auxiliary calls may be absent; the full turn cost is unknown.",
			"member.turnCoverageWithOneShot": "Only recorded main requests, automatic compaction, automatic review and direct subtask calls owned by this turn are shown. Other subtask and auxiliary calls may be absent; the full turn cost is unknown.",
			"member.viewRequestLedger": "View request ledger",
			"member.requestRowsNote": "Original hold, release and debit rows are retained. A usage charge may appear on multiple rows; do not add them. Select a record to inspect its details.",
			"member.requestRowsPartial": "More records remain. This page cannot identify a unique debit entry.",
			"member.requestDebitMissing": "No debit entry is currently recorded. This does not mean zero cost.",
			"member.requestDebitAmbiguous": "Multiple debit entries exist. No unique entry can be selected automatically; inspect their details.",
			"member.requestRowsCurrent": "End of currently recorded results. This does not prove complete turn coverage or final settlement.",
			"member.unknown": "Unknown",
			"member.readFailure.wait_timeout": "The interface’s 15-second wait expired without a read result. This does not mean the server timed out or the operation was cancelled.",
			"member.readFailure.call_failed": "The read call did not return normally. Its cause and HTTP status are unavailable.",
			"member.readLoading": "Loading…",
			"member.readUnavailable": "Member records are unavailable. Check the identity and service status on this page.",
			"member.readRefresh": "Refresh",
			"member.applyFilters": "Apply filters",
			"member.pageSnapshotNote": "Pages reflect the live ledger; new entries may change results between pages.",
			"member.movement": "Wallet movement",
			"member.charge": "Usage charge",
			"member.entryCompleted": "Completed",
			"member.entryPending": "Pending",
			"member.direction.credit": "Credit",
			"member.direction.debit": "Debit",
			"member.direction.zero": "No movement",
			"member.settlement.finalized": "Finalized",
			"member.settlement.pending": "Pending verification",
			"member.settlement.unknown": "Settlement unknown",
			"member.settlement.not_applicable": "Not applicable",
			"member.associationConflict": "Association conflict: check request and usage evidence.",
			"member.association": "Association",
			"member.association.matched": "Matched",
			"member.association.conflict": "Conflict",
			"member.association.unknown": "Unknown",
			"member.association.not_applicable": "Not applicable",
			"member.referenceNo": "Business reference",
			"member.requestEvidence": "Request evidence",
			"member.authorizationId": "Authorization ID",
			"member.authorizationRequestId": "Authorization request ID (physical attempt)",
			"member.parentTask": "Parent task ID",
			"member.notRecorded": "Not recorded",
			"member.model": "Model",
			"member.provider": "Provider",
			"member.usageAuthority": "Usage authority",
			"member.createdAt": "Created at",
			"member.sendingAt": "Sending at",
			"member.usageReceivedAt": "Usage received at",
			"member.settledAt": "Settled at",
			"member.expiresAt": "Expires at",
			"member.usageEvidence": "Usage evidence",
			"member.invalidReceipt": "Invalid usage receipt; usage is not shown as zero.",
			"member.source": "Source",
			"member.usageSource.usage_event": "Usage event",
			"member.usageSource.trusted_receipt": "Trusted receipt",
			"member.usageEventId": "Usage event ID",
			"member.usageRequestId": "Usage request ID (physical attempt)",
			"member.promptTokens": "Prompt tokens",
			"member.completionTokens": "Completion tokens",
			"member.cacheHitTokens": "Cache hit tokens",
			"member.cacheMissTokens": "Cache miss tokens",
			"member.reason": "Reason",
			"member.storedPricing": "Stored pricing snapshot",
			"member.pricingProvenance": "Snapshot may be original or a legacy backfill; it is not proof of a fully immutable original record.",
			"member.pricingVersion": "Pricing version",
			"member.multiplier": "Multiplier",
			"member.currency": "Currency",
			"member.unit": "Unit",
			"member.snapshotHash": "Snapshot hash",
			"member.inputHitRate": "Input cache-hit rate (nanoyuan / million tokens)",
			"member.inputMissRate": "Input cache-miss rate (nanoyuan / million tokens)",
			"member.outputRate": "Output rate (nanoyuan / million tokens)",
			"member.cumulativeReconciliation": "This is the current cumulative reconciliation record, not this request’s price or usage.",
			"member.usageDate": "Usage date",
			"member.openNotificationsNote": "Up to 20 current unresolved notifications. Content may change; this is not a history.",
			"member.availableAtStop": "Available balance at stop",
			"member.requiredAmount": "Required amount",
			"member.availableAtRequest": "Available balance at request",
			"member.ledgerType.all": "All types",
			"member.ledgerType.topup": "Top-up",
			"member.ledgerType.manual_topup": "Manual credit",
			"member.ledgerType.realtime_debit": "Real-time debit",
			"member.ledgerType.freeze": "Reservation",
			"member.ledgerType.freeze_release": "Reservation release",
			"member.ledgerType.official_reconciliation_charge": "Reconciliation charge",
			"member.ledgerType.official_reconciliation_refund": "Reconciliation refund",
			"member.ledgerType.refund": "Refund",
			"member.ledgerType.void": "Void",
			"member.ledgerType.other": "Other",
			"member.error.MEMBERSHIP_LOGIN_REQUIRED": "Sign in to your member account.",
			"member.error.MEMBERSHIP_READ_SESSION_CHANGED": "Member session changed. Verify your identity and query again.",
			"member.error.MEMBERSHIP_READ_ABORTED": "Read aborted. Verify your identity and query again.",
			"member.error.MEMBERSHIP_LEDGER_QUERY_INVALID": "Invalid filters. Check dates and type.",
			"member.error.MEMBERSHIP_LEDGER_CURSOR_INVALID": "Invalid page cursor. Refresh the ledger.",
			"member.error.MEMBERSHIP_LEDGER_ID_INVALID": "Invalid ledger ID.",
			"member.error.MEMBERSHIP_READ_CONTRACT_INVALID": "The service returned an incomplete or invalid read response. It was not applied. Read again later.",
			"member.error.MEMBERSHIP_READ_FAILED": "This read did not complete. Read the original record again; this does not resend business requests or change the ledger.",
			"member.error.LEDGER_ENTRY_NOT_FOUND": "This ledger entry is missing or inaccessible.",
			"member.error.INVALID_LEDGER_CURSOR": "Invalid page cursor. Refresh the ledger.",
			"member.error.INVALID_LEDGER_QUERY": "Invalid filters. Check dates and type.",
			"member.error.INVALID_LEDGER_ID": "Invalid ledger ID.",
			"member.paymentUnavailable": "This client cannot submit top-up orders yet.",
			"member.accountMenu": "Account menu",
			"member.unknownIdentity": "Identity unavailable",
			"member.menuTitle": "Member account actions",
			"member.balance": "Balance",
			"member.balanceAndLedger": "Balance",
			"member.accountBrand": "汇作AI account",
			"member.business.video": "Video editing",
			"member.business.characters": "Drama characters",
			"member.business.video-cards": "Video cards",
			"member.browserExtension": "Browser extension",
			"member.goLogin": "Sign in",
			"member.refresh": "Refresh balance",
			"member.unavailable": "Unavailable",
			"member.overview": "Overview",
			"member.ledger": "Ledger",
			"member.topup": "Top up",
			"member.account": "Account",
			"member.help": "Help",
			"member.logout": "Sign out",
			"member.close": "Close member center",
			"member.center": "Member center",
			"member.notWired": "Member identity and services are not connected. Account queries and changes are unavailable.",
			"member.noLedger": "The ledger service is not connected. Record availability is unknown.",
			"member.topupBlocked": "Top-up permission is unconfirmed. Submission is disabled.",
			"member.submit": "Submit top up",
			"member.messages": "Member messages",
			"member.messagesUnavailable": "The message service is not connected.",
			"member.helpText": "Account, balance and ledger values come from the member service. Keep the request identifier for support.",
			"member.failed": "The operation did not complete. Try again later.",
			"member.busy": "Working",
			"member.pending": "Cost pending verification",
			"member.settled": "Settled",
			"member.feeUnavailable": "Cost unavailable",
			"member.event": "Ledger event",
			"member.memberId": "Member ID",
			"member.phone": "Phone",
			"member.nativeActions": "Settings and browser extensions",
			"member.brand": "汇作AI",
			"member.navigation": "Member navigation",
			"member.back": "Back to workspace",
			"member.installExtension": "Install browser extension",
			"member.extensionUnavailable": "This desktop version does not support this installation entry. Use a supported 汇作AI version.",
			"member.extensionFailed": "Could not open extension setup. Try again later.",
			"member.extensionPending": "Extension files are ready. In Chrome extensions, enable Developer mode, choose Load unpacked, then select the opened extension folder. Connectivity has not been verified.",
			"member.extensionChromeMissing": "Extension files are ready, but Chrome was not found. Install Chrome and reopen these instructions; manual loading is still required.",
			"member.extensionOpenFailed": "Extension files are ready, but the complete setup instructions could not be opened. Try opening them again; manual loading is still required.",
			"member.extensionChromeMissingOpenFailed": "Extension files are ready, but Chrome was not found and the instructions could not be opened. Install Chrome and try again; manual loading is still required.",
			"member.sessionReason.login_required": "Sign in to view member information.",
			"member.sessionReason.session_expired": "Your member session has expired. Sign in again.",
			"member.retryIdentity": "Retry identity verification",
			"member.membershipInactive": "Membership is not active. Contact the service provider.",
			"member.nextAction.top_up": "The account requires a top-up. Check top-up status; this client cannot submit orders yet.",
			"member.nextAction.contact_support": "Contact support about the account status.",
			"member.nextAction.await_service": "Wait for member service activation or contact the provider. Repeated sign-in or top-ups will not activate it.",
			"member.nextAction.await_admin_key_binding": "Contact an administrator about service configuration. No personal provider key is needed.",
			"member.topupEligibilityUnknown": "Top-up eligibility is unconfirmed.",
			"member.topupNotAllowed": "Top-ups are currently unavailable for this account.",
			"member.topupReason.ACCOUNT_RESTRICTED": "Account restricted; top-ups are unavailable.",
			"member.topupReason.SERVICE_NOT_READY": "Member service is not ready; top-ups are unavailable.",
			"member.topupReason.PAYMENT_NOT_ENABLED": "Payment is not enabled; top-ups are unavailable.",
			"member.serviceAccess": "Member service and payment status",
			"member.serviceAccessText": "Service activation, account access and payments have separate states. Contact the provider when activation is pending or the account is restricted. This client cannot submit top-up orders. Sign in before using 汇作AI business features. Once signed in, local workspaces, BYOK and user-paid Ark do not require a membership top-up or activation of the member model service. Member model calls remain subject to that service’s eligibility and limits.",
			"member.memberAccount": "Member account",
			"member.statusUnknown": "Account status unconfirmed",
			"member.billingPlanUnknown": "Billing plan unconfirmed",
			"member.billingRules": "Billing rules",
			"member.walletOverview": "Wallet overview",
			"member.available": "Available balance",
			"member.availableNote": "Available for new tasks, subject to authorization",
			"member.goTopup": "View top-up status",
			"member.reserved": "Historical call holds / refund reserves",
			"member.reservedNote": "Existing holds remain recorded. New-policy calls add no hold; refund reserves are unchanged.",
			"member.monthSettled": "Settled this month",
			"member.monthNote": "Includes reconciliation adjustments this month",
			"member.pendingFee": "Unverified cost",
			"member.pendingUnknown": "Not available",
			"member.pendingNote": "Usage unconfirmed, not counted as zero",
			"member.serverPending": "Server pending entries:",
			"member.recentLedger": "Recent ledger",
			"member.allLedger": "All ledger entries",
			"member.reserveWarning": "A hold is not a charge, and zero hold does not mean free. Settled entries show actual costs; unconfirmed costs are not zero.",
			"member.feeNote": "Billing details",
			"member.more": "View details",
			"member.feeExplanation": "New no-hold calls settle actual usage at the authorized price. Historical calls retain their original rules; unknown costs remain pending without generating again.",
			"member.todayDebit": "Charges today",
			"member.monthTopup": "Top-ups this month",
			"member.reconciliation": "Reconciliation",
			"member.adjustment": "Adjustments",
			"member.all": "View all",
			"member.viewLedger": "View ledger",
			"member.noMessages": "No member messages.",
			"member.taskService": "Task / service",
			"member.beijingTime": "Beijing time",
			"member.amount": "Amount",
			"member.status": "Status",
			"member.noRecords": "No entries match the current filters.",
			"member.accountTopup": "Top up account",
			"member.topupAmount": "Top-up amount",
			"member.custom": "Custom",
			"member.customAmount": "Custom amount (CNY)",
			"member.paymentMethod": "Payment method",
			"member.alipay": "Alipay",
			"member.officialPayment": "Official payment page",
			"member.pay": "Pay",
			"member.paymentNote": "Once top-up is connected, payment and credit status still require server confirmation.",
			"member.topupHistory": "Top-up history",
			"member.refreshOrders": "Refresh orders",
			"member.orders": "Orders",
			"member.orderUnavailable": "Order service unavailable; records unconfirmed.",
			"member.manualHistory": "Manual credit history",
			"member.balanceDetails": "Balance details",
			"member.ledgerRange": "Default range: last 30 days, in Beijing time.",
			"member.startDate": "Start date",
			"member.endDate": "End date",
			"member.type": "Type",
			"member.allTypes": "All types",
			"member.allStatus": "All statuses",
			"member.loadMore": "Load more",
			"member.accountInfo": "Account information",
			"member.registered": "Registration date",
			"member.terms": "Terms of service",
			"member.privacy": "Privacy policy",
			"member.device": "Current device",
			"member.changePassword": "Change password",
			"member.passwordNote": "Changing your password in the app is not supported in this version.",
			"member.currentPassword": "Current password",
			"member.newPassword": "New password",
			"member.confirmPassword": "Confirm new password",
			"member.savePassword": "Save new password",
			"member.helpTitle": "Help and billing",
			"member.authorization": "Preauthorization",
			"member.authorizationText": "New actual-charge-no-hold-v1 requests reserve no model-call funds and have no 15-unsettled-request or ¥4 provider-risk admission limit. A valid account and positive balance are required at initiation and first send. Historical authorizations keep their original billing mode; an unconfirmed policy never silently downgrades.",
			"member.usage": "Real-time usage",
			"member.usageText": "The server records verified usage events in the wallet and ledger. Returning to a payment page does not credit funds.",
			"member.reconciliationHelp": "Official reconciliation",
			"member.reconciliationHelpText": "Official usage is a reconciliation source. Daily aggregate differences do not automatically charge new-policy calls again. Unattributed differences remain pending; history is preserved.",
			"member.lowBalance": "Insufficient balance",
			"member.lowBalanceText": "A zero or negative balance pauses new paid sends. Already-sent requests still settle actual usage and may make the balance negative. Top-ups cover debt first; new calls resume only with a positive balance and no other restriction.",
			"member.support": "Contact support",
			"member.supportText": "There is no support reference to copy on this page yet. Do not send keys, passwords, cookies, or payment credentials.",
			"member.copyReference": "Copy support reference",
			"member.ledgerDetail": "Ledger details",
			"member.closeDetail": "Close details",
			"member.reference": "Reference",
			"member.description": "Description",
			"member.afterBalance": "Balance after entry",
			"member.login": "Member sign in",
			"member.password": "Password",
			"member.existingPasswordLogin": "Sign in with your existing member phone number and password.",
			"member.smsRecoveryUnavailable": "SMS registration and password recovery are not open yet. Existing password members can sign in directly.",
			"member.memberAccessRestricted": "Member calls are restricted. Check the account guidance. Local features and other models remain available.",
			"member.error.MEMBERSHIP_PASSWORD_LOGIN_UNAVAILABLE": "Password sign-in is not ready yet. Try again later; this does not mean your password is wrong.",
			"member.sendCode": "Send code",
			"member.smsCode": "SMS code",
			"member.codeSent": "Code sent. Valid until (Beijing time):",
			"member.logoutUnconfirmed": "Signed out locally. Server revocation is unconfirmed.",
			"member.session.unavailable": "This client has not received member connection status; sign-in and account queries are temporarily unavailable.",
			"member.session.verifying": "Verifying member identity…",
			"member.session.signed_out": "Signed out or session expired. Sign in again.",
			"member.session.error": "Membership verification did not complete. Reading status again will not sign in or resend tasks.",
			"member.session.authenticated": "Member identity verified.",
			"member.state.active": "Account active",
			"member.state.balance_paused": "Balance restriction; new member calls paused",
			"member.state.service_opening": "Service not ready",
			"member.state.manual_frozen": "Account manually restricted",
			"member.state.disabled": "Account disabled",
			"member.state.freeze_reason_unknown": "Account freeze reason unconfirmed",
			"member.logout.revoked": "Signed out; server session revoked.",
			"member.logout.unconfirmed": "Signed out locally; server revocation unconfirmed.",
			"member.logout.not_requested": "Signed out locally; no valid server session to revoke.",
			"member.error.MEMBERSHIP_CREDENTIALS_UNAVAILABLE": "This client has not received member connection status; sign-in and account queries are temporarily unavailable. Try again later.",
			"member.error.MEMBERSHIP_SESSION_CHANGED": "Member identity changed. Start the action again.",
			"member.error.MEMBERSHIP_PHONE_INVALID": "Enter a valid 11-digit phone number.",
			"member.error.MEMBERSHIP_LOGIN_INPUT_INVALID": "Check the phone number and sign-in details.",
			"member.error.MEMBERSHIP_SMS_UNAVAILABLE": "Code delivery did not complete. Try again later.",
			"member.recheckIdentity": "Read status again",
			"member.checkOperation": "Check previous operation",
			"member.recovery.operation_checking": "Checking the previous operation without resubmitting it.",
			"member.recovery.operation_unrecoverable": "No queryable operation record is available. Reading current status cannot recover the previous result; sign-in and sign-out are paused.",
			"member.recovery.checking": "Reading account status.",
			"member.recovery.operation_pending": "The result is not yet confirmed. Check the previous operation without resubmitting it; sign-in and sign-out remain unavailable.",
			"member.recovery.operation_unconfirmed": "The previous operation is still unconfirmed. Repeated checks may not recover it. Do not sign in or out again.",
			"member.recovery.display_unavailable": "Account status cannot be confirmed. Read status again.",
			"member.recovery.owner_verifying": "The account service is still verifying. Read status again later.",
			"member.recovery.component_unavailable": "Safe recovery is unavailable. The operation was not sent. Check status or update the client.",
			"member.error.MEMBERSHIP_SESSION_UNAVAILABLE": "The member operation or status is unconfirmed. Read status again.",
			"member.error.MEMBERSHIP_LOGIN_CREDENTIALS_INVALID": "Member account or password verification failed. Check your latest password.",
			"member.error.MEMBERSHIP_PASSWORD_SETUP_REQUIRED": "This member account has no password set. Set a password before signing in.",
			"member.error.MEMBERSHIP_LOGIN_DENIED": "Account sign-in is restricted. Contact support.",
			"member.error.MEMBERSHIP_LOGOUT_UNCONFIRMED": "Previous session revocation unconfirmed. Account was not switched.",
			"member.error.MEMBERSHIP_SESSION_EXPIRED": "Session expired. Sign in again.",
			"member.error.MEMBERSHIP_CREDENTIAL_INVALID": "Saved sign-in credential is invalid. Sign in again."
		};
		//#endregion
		//#region src/client/index.ts
		/** Services consumed by the plugin. */
		const inject = [
			"slots",
			"locale",
			"layout",
			"remote",
			"remote.membership",
			"connection"
		];
		/** Register locale-owned member surfaces and the completed-turn entry.
		* @param ctx - Client plugin context.
		*/
		function apply(ctx) {
			ctx.effect(() => ctx.locale.register("membership", {
				zh,
				en
			}), "ui-membership: dictionaries");
			registerMembershipSlots(ctx);
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map