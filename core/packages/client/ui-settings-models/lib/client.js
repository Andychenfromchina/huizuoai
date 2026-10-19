window.__ModuleLoader__.load({
	id: "@deepseek-ai/dsh-client-ui-settings-models",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		let _deepseek_ai_dsh_client_store = require("@deepseek-ai/dsh-client-store");
		//#region src/client/apiKey.ts
		/**
		* Browser-side judgement of a typed API key.
		* @module @deepseek-ai/dsh-client-ui-settings-models/apiKey
		*/
		/**
		* Twin of `normalizeApiKey` in `@deepseek-ai/dsh-llm`: printable ASCII, space
		* excluded. Client packages reference only client packages, so the charset
		* rule is mirrored here rather than imported; keep the two in step, as
		* `validateDeepSeekModels` is kept in step with the host's `catalogModel`.
		*/
		const LEGAL_API_KEY = /^[\x21-\x7E]+$/;
		/**
		* A pasted `NAME=value` environment line. Two narrowings keep real keys clear
		* of it: the name must be upper-case, so `sk-` forms break at the hyphen, and
		* the `=` must be followed by something other than another `=`, so base64
		* padding on an all-upper-case key (`ABCD==`) is not mistaken for an
		* assignment. This heuristic runs only here — a resolver applying it could
		* lock a user out of a gateway whose key legitimately takes this shape, with
		* the environment refusing it too and no way through.
		*/
		const ENV_LINE = /^[A-Z][A-Z0-9_]*=[^=]/;
		/** Whether a value is wrapped in one matching pair of quotes. */
		function isQuoted(value) {
			const first = value[0];
			if (first !== "\"" && first !== "'" && first !== "`") return false;
			return value.length > 1 && value.endsWith(first);
		}
		/**
		* Judge the key input's current value.
		*
		* An empty field is not a failure: every card opens with it empty even when a
		* key is already stored, where it means keep that one. A field holding only
		* whitespace is a failure rather than an empty field, so typed input is never
		* silently discarded.
		* @param draft - the key input's current value, untrimmed.
		* @returns the copy key for a field-level failure, or `undefined` to allow submit.
		*/
		function apiKeyFailure(draft) {
			if (draft.length === 0) return void 0;
			const value = draft.trim();
			if (value.length === 0) return "keyBlank";
			if (ENV_LINE.test(value) || isQuoted(value)) return "keyIllegalCharacters";
			if (!LEGAL_API_KEY.test(value)) return "keyIllegalCharacters";
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-models/src/client/ModelsSection.module.css.mjs
		const css$2 = ".nLCC-q_section{max-width:720px;color:var(--dsw-alias-label-primary);flex-direction:column;gap:12px;display:flex}.nLCC-q_title{color:var(--dsw-alias-label-primary);margin:0;font-size:16px;font-weight:500;line-height:24px}.nLCC-q_intro{color:var(--dsw-alias-label-tertiary);margin:0;font-size:14px;line-height:22px}.nLCC-q_notice{color:var(--dsw-alias-state-warn-label);margin:0;font-size:12px;line-height:18px}.nLCC-q_savedNotice{color:var(--dsw-alias-state-success-primary);margin:0;font-size:12px;line-height:18px}.nLCC-q_rows{flex-direction:column;gap:8px;margin:12px 0 0;padding:0;list-style:none;display:flex}.nLCC-q_rowCard{border:.5px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl);flex-direction:column;gap:12px;padding:12px 14px;display:flex}.nLCC-q_rowHead{align-items:center;gap:10px;display:flex}.nLCC-q_rowIdentity{align-items:center;gap:6px;min-width:0;display:inline-flex}.nLCC-q_rowName{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}.nLCC-q_rowTag{border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs);color:var(--dsw-alias-label-secondary);flex:none;padding:1px 6px;font-size:11px;line-height:16px}.nLCC-q_credentialDot{box-sizing:border-box;corner-shape:round;border-radius:50%;flex:none;width:8px;height:8px;display:inline-block}.nLCC-q_credentialDotConfigured{background:var(--dsw-alias-state-success-primary)}.nLCC-q_credentialDotMissing{background:var(--dsw-alias-state-error-primary)}.nLCC-q_rowActions{align-items:center;gap:4px;margin-left:auto;display:inline-flex}.nLCC-q_primaryButton,.nLCC-q_secondaryButton,.nLCC-q_addButton{box-sizing:border-box;border-radius:var(--dsw-radius-md);height:36px;font:inherit;cursor:pointer;border:none;justify-content:center;align-items:center;gap:4px;padding:0 14px;font-size:14px;line-height:22px;display:inline-flex}.nLCC-q_primaryButton{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}.nLCC-q_primaryButton:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}.nLCC-q_secondaryButton,.nLCC-q_addButton{border:.5px solid var(--dsw-alias-border-l3);color:var(--dsw-alias-label-primary);background:0 0}.nLCC-q_secondaryButton:hover:not(:disabled),.nLCC-q_addButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.nLCC-q_secondaryButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-solid)}.nLCC-q_dangerButton{box-sizing:border-box;border-radius:var(--dsw-radius-md);height:36px;color:var(--dsw-alias-state-error-primary);font:inherit;cursor:pointer;background:0 0;border:none;justify-content:center;align-items:center;padding:0 14px;font-size:14px;line-height:22px;display:inline-flex}.nLCC-q_dangerButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}.nLCC-q_rowActions .nLCC-q_secondaryButton,.nLCC-q_rowActions .nLCC-q_dangerButton{border-radius:var(--dsw-radius-sm);height:28px;padding:0 10px;font-size:12px;line-height:18px}.nLCC-q_primaryButton:disabled,.nLCC-q_secondaryButton:disabled,.nLCC-q_dangerButton:disabled,.nLCC-q_addButton:disabled,.nLCC-q_linkButton:disabled,.nLCC-q_addModelButton:disabled{opacity:.4;cursor:default}.nLCC-q_primaryButton:focus-visible,.nLCC-q_secondaryButton:focus-visible,.nLCC-q_dangerButton:focus-visible,.nLCC-q_addButton:focus-visible,.nLCC-q_linkButton:focus-visible,.nLCC-q_addModelButton:focus-visible,.nLCC-q_iconButton:focus-visible,.nLCC-q_customizedSummary:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline:none}.nLCC-q_editor{border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform);flex-direction:column;gap:14px;padding:14px 16px;display:flex}.nLCC-q_editorHeader{align-items:baseline;gap:8px;display:flex}.nLCC-q_editorTitle{color:var(--dsw-alias-label-primary);font-size:14px;font-weight:500;line-height:22px}.nLCC-q_editorRoute{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.nLCC-q_field{flex-direction:column;gap:6px;display:flex}.nLCC-q_fieldLabel{color:var(--dsw-alias-label-secondary);align-items:center;gap:10px;font-size:12px;font-weight:500;line-height:18px;display:inline-flex}.nLCC-q_linkButton{box-sizing:border-box;border-radius:var(--dsw-radius-sm);height:28px;color:var(--dsw-alias-label-tertiary);font:inherit;cursor:pointer;background:0 0;border:none;align-items:center;padding:0 10px;font-size:12px;line-height:18px;display:inline-flex}.nLCC-q_linkButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}.nLCC-q_advancedHint{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:18px}.nLCC-q_editorActions{justify-content:flex-end;gap:8px;display:flex}.nLCC-q_addBlock{flex-direction:column;gap:12px;display:flex}.nLCC-q_addActions{display:flex}.nLCC-q_addButton{border:1px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);flex:1 1 0;gap:6px;min-width:180px;height:44px}.nLCC-q_addModes{flex-direction:column;align-items:flex-start;gap:8px;display:flex}.nLCC-q_addPanel{flex-direction:column;gap:14px;display:flex}.nLCC-q_addPanel[hidden]{display:none}.nLCC-q_addCard,.nLCC-q_setupCard{border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform);flex-direction:column;gap:14px;padding:14px 16px;list-style:none;display:flex}.nLCC-q_addCard .nLCC-q_editor,.nLCC-q_setupCard .nLCC-q_editor{background:0 0;padding:0}.nLCC-q_customized{border-top:.5px solid var(--dsw-alias-border-l2);padding-top:10px}.nLCC-q_customizedSummary{border-radius:var(--dsw-radius-sm);cursor:pointer;width:fit-content;color:var(--dsw-alias-label-secondary);align-items:center;gap:6px;margin-left:-4px;padding:2px 4px;font-size:12px;font-weight:500;line-height:18px;list-style:none;display:flex}.nLCC-q_customizedSummary::-webkit-details-marker{display:none}.nLCC-q_customizedSummary:before{content:\"\";border-bottom:1.5px solid;border-right:1.5px solid;width:5px;height:5px;transition:transform .12s;transform:rotate(-45deg)translate(-1px,-1px)}.nLCC-q_customized[open]>.nLCC-q_customizedSummary:before{transform:rotate(45deg)translate(-1px,-1px)}.nLCC-q_customizedSummary:hover{color:var(--dsw-alias-label-primary)}.nLCC-q_customizedBody{flex-direction:column;gap:12px;padding-top:12px;display:flex}.nLCC-q_modelCatalog{border-top:.5px solid var(--dsw-alias-border-l2);flex-direction:column;gap:10px;padding-top:12px;display:flex}.nLCC-q_modelCatalogHeading{flex-direction:column;gap:2px;display:flex}.nLCC-q_modelCatalogTitle{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:500;line-height:18px}.nLCC-q_modelCatalogMeta,.nLCC-q_modelEmpty{color:var(--dsw-alias-label-tertiary);margin:0;font-size:12px;line-height:18px}.nLCC-q_modelList{flex-direction:column;gap:8px;display:flex}.nLCC-q_modelListHead{justify-content:space-between;align-items:flex-start;gap:12px;display:flex}.nLCC-q_modelEntry{border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);padding:6px}.nLCC-q_modelRow{grid-template-columns:minmax(0,1.4fr) minmax(0,1fr) auto auto;align-items:center;gap:6px;display:grid}.nLCC-q_iconButton{box-sizing:border-box;border-radius:var(--dsw-radius-sm);width:28px;height:28px;color:var(--dsw-alias-label-tertiary);cursor:pointer;background:0 0;border:none;justify-content:center;align-items:center;display:inline-flex}.nLCC-q_iconButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}.nLCC-q_iconButton:disabled{cursor:default;opacity:.4}.nLCC-q_iconButtonDanger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);color:var(--dsw-alias-state-error-primary)}.nLCC-q_modelAdvanced{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:8px 4px 2px;display:grid}.nLCC-q_modelField{flex-direction:column;gap:4px;min-width:0;display:flex}.nLCC-q_modelInputTypes{border:none;grid-column:1/-1;min-width:0;margin:0;padding:0}.nLCC-q_modelInputTypes legend{margin-bottom:4px;padding:0}.nLCC-q_modelInputChoices{flex-wrap:wrap;align-items:center;gap:16px;min-height:32px;display:flex}.nLCC-q_modelFieldLabel{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.nLCC-q_modelEmpty{border:1px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-lg);text-align:center;padding:12px}.nLCC-q_addModelButton{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-sm);height:28px;color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;background:0 0;align-self:flex-start;align-items:center;gap:4px;padding:0 10px;font-size:12px;line-height:18px;display:inline-flex}.nLCC-q_addModelButton:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}.nLCC-q_input{box-sizing:border-box;border:.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);width:100%;height:32px;font:inherit;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);padding:0 10px;font-size:14px;line-height:22px}select.nLCC-q_input{cursor:pointer;max-width:240px}.nLCC-q_input:focus{border-color:var(--dsw-alias-state-business-primary);outline:none}.nLCC-q_input::placeholder{color:var(--dsw-alias-label-dimmed)}.nLCC-q_input:disabled{opacity:.6;cursor:default}.nLCC-q_selectInput{appearance:none;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 12 12' fill='none'%3E%3Cpath d='M3 4.5L6 7.5L9 4.5' stroke='%2381858C' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E\");background-position:right 12px center;background-repeat:no-repeat;background-size:12px 12px;padding-right:32px}.nLCC-q_error{color:var(--dsw-alias-state-error-primary);margin:0;font-size:12px;line-height:18px}.nLCC-q_deleteDialog{width:min(480px,100%)}.nLCC-q_deleteConfirm:not(:disabled){border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}.nLCC-q_deleteConfirm:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}.nLCC-q_hiddenLabel{clip:rect(0 0 0 0);white-space:nowrap;width:1px;height:1px;position:absolute;overflow:hidden}@media (prefers-reduced-motion:reduce){.nLCC-q_customizedSummary:before,.nLCC-q_switchThumb{transition:none}}.nLCC-q_fetchDialog{--dsh-scrollbar-thumb:var(--dsw-alias-scrollbar-bg-l2);--dsh-scrollbar-thumb-hover:var(--dsw-alias-scrollbar-hover-l2);max-width:520px}.nLCC-q_candidateToolbar{align-items:center;gap:8px;margin-bottom:6px;display:flex}.nLCC-q_candidateSearch{flex:240px;min-width:0}.nLCC-q_candidateList{flex-direction:column;gap:2px;max-height:320px;margin:0;padding:0;list-style:none;display:flex;overflow-y:auto}.nLCC-q_candidate{border-radius:var(--dsw-radius-md)}.nLCC-q_candidateLabel{cursor:pointer;align-items:center;gap:8px;padding:6px 8px;display:flex}.nLCC-q_candidateId{min-width:0;font-family:var(--ds-font-family-code);text-overflow:ellipsis;white-space:nowrap;flex:auto;font-size:13px;overflow:hidden}.nLCC-q_candidateEmpty{color:var(--dsw-alias-label-secondary);text-align:center;margin:24px 0;font-size:13px;line-height:20px}";
		const tagId$2 = "@deepseek-ai/dsh-client-ui-settings-models/ModelsSection.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$2) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-models";
			tag.dataset.pluginCss = tagId$2;
			tag.textContent = css$2;
			document.head.appendChild(tag);
		}
		var ModelsSection_module_css_default = {
			"addActions": "nLCC-q_addActions",
			"addBlock": "nLCC-q_addBlock",
			"addButton": "nLCC-q_addButton",
			"addCard": "nLCC-q_addCard",
			"addModelButton": "nLCC-q_addModelButton",
			"addModes": "nLCC-q_addModes",
			"addPanel": "nLCC-q_addPanel",
			"advancedHint": "nLCC-q_advancedHint",
			"candidate": "nLCC-q_candidate",
			"candidateEmpty": "nLCC-q_candidateEmpty",
			"candidateId": "nLCC-q_candidateId",
			"candidateLabel": "nLCC-q_candidateLabel",
			"candidateList": "nLCC-q_candidateList",
			"candidateSearch": "nLCC-q_candidateSearch",
			"candidateToolbar": "nLCC-q_candidateToolbar",
			"credentialDot": "nLCC-q_credentialDot",
			"credentialDotConfigured": "nLCC-q_credentialDotConfigured",
			"credentialDotMissing": "nLCC-q_credentialDotMissing",
			"customized": "nLCC-q_customized",
			"customizedBody": "nLCC-q_customizedBody",
			"customizedSummary": "nLCC-q_customizedSummary",
			"dangerButton": "nLCC-q_dangerButton",
			"deleteConfirm": "nLCC-q_deleteConfirm",
			"deleteDialog": "nLCC-q_deleteDialog",
			"editor": "nLCC-q_editor",
			"editorActions": "nLCC-q_editorActions",
			"editorHeader": "nLCC-q_editorHeader",
			"editorRoute": "nLCC-q_editorRoute",
			"editorTitle": "nLCC-q_editorTitle",
			"error": "nLCC-q_error",
			"fetchDialog": "nLCC-q_fetchDialog",
			"field": "nLCC-q_field",
			"fieldLabel": "nLCC-q_fieldLabel",
			"hiddenLabel": "nLCC-q_hiddenLabel",
			"iconButton": "nLCC-q_iconButton",
			"iconButtonDanger": "nLCC-q_iconButtonDanger",
			"input": "nLCC-q_input",
			"intro": "nLCC-q_intro",
			"linkButton": "nLCC-q_linkButton",
			"modelAdvanced": "nLCC-q_modelAdvanced",
			"modelCatalog": "nLCC-q_modelCatalog",
			"modelCatalogHeading": "nLCC-q_modelCatalogHeading",
			"modelCatalogMeta": "nLCC-q_modelCatalogMeta",
			"modelCatalogTitle": "nLCC-q_modelCatalogTitle",
			"modelEmpty": "nLCC-q_modelEmpty",
			"modelEntry": "nLCC-q_modelEntry",
			"modelField": "nLCC-q_modelField",
			"modelFieldLabel": "nLCC-q_modelFieldLabel",
			"modelInputChoices": "nLCC-q_modelInputChoices",
			"modelInputTypes": "nLCC-q_modelInputTypes",
			"modelList": "nLCC-q_modelList",
			"modelListHead": "nLCC-q_modelListHead",
			"modelRow": "nLCC-q_modelRow",
			"notice": "nLCC-q_notice",
			"primaryButton": "nLCC-q_primaryButton",
			"rowActions": "nLCC-q_rowActions",
			"rowCard": "nLCC-q_rowCard",
			"rowHead": "nLCC-q_rowHead",
			"rowIdentity": "nLCC-q_rowIdentity",
			"rowName": "nLCC-q_rowName",
			"rowTag": "nLCC-q_rowTag",
			"rows": "nLCC-q_rows",
			"savedNotice": "nLCC-q_savedNotice",
			"secondaryButton": "nLCC-q_secondaryButton",
			"section": "nLCC-q_section",
			"selectInput": "nLCC-q_selectInput",
			"setupCard": "nLCC-q_setupCard",
			"switchThumb": "nLCC-q_switchThumb",
			"title": "nLCC-q_title"
		};
		//#endregion
		//#region src/client/EditorFooter.tsx
		/**
		* Render one provider card's action row.
		* @param props - the labels, commit gating, and handlers the owning card supplies.
		* @returns the cancel/commit row.
		*/
		function EditorFooter(props) {
			const { t } = props;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: ModelsSection_module_css_default["editorActions"],
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: ModelsSection_module_css_default["secondaryButton"],
					disabled: props.busy,
					onClick: props.onCancel,
					children: t(props.cancelLabelKey ?? "cancel")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: ModelsSection_module_css_default["primaryButton"],
					disabled: props.submitDisabled,
					onClick: props.onSubmit,
					children: props.busy ? t(props.submitBusyLabelKey) : t(props.submitLabelKey)
				})]
			});
		}
		//#endregion
		//#region src/client/ModelInputTypes.tsx
		/**
		* Edit a nonempty set of input types, displaying inherited types before an override exists.
		* @param props - model declaration and row replacement action.
		* @returns the labeled text and image checkboxes.
		*/
		function ModelInputTypes({ model, field, position, disabled, fallback, t, onChange }) {
			const modalities = model[field];
			const selected = Array.isArray(modalities) && modalities.length > 0 ? modalities : fallback ?? ["text"];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("fieldset", {
				className: ModelsSection_module_css_default["modelInputTypes"],
				"aria-label": `${t("modelInputTypes")} ${String(position)}`,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("legend", {
					className: ModelsSection_module_css_default["modelFieldLabel"],
					children: t("modelInputTypes")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: ModelsSection_module_css_default["modelInputChoices"],
					children: ["text", "image"].map((modality) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Checkbox, {
						label: t(modality === "text" ? "modelInputText" : "modelInputImage"),
						checked: selected.includes(modality),
						disabled: disabled || selected.length === 1 && selected.includes(modality),
						onChange: (checked) => {
							const nextSelected = ["text", "image"].filter((value) => value === modality ? checked : selected.includes(value));
							const next = {
								...model,
								[field]: nextSelected
							};
							if (field === "inputModalities" && !nextSelected.includes("image")) {
								Reflect.deleteProperty(next, "imagePixelBudget");
								Reflect.deleteProperty(next, "imageMaxBytes");
							}
							onChange(next);
						}
					}, modality))
				})]
			});
		}
		//#endregion
		//#region src/client/ModelRow.tsx
		/**
		* Render consistent model identity, capacity, and input-type controls.
		* @param props - drafted fields and their owning editor's actions.
		* @returns one expandable model entry.
		*/
		function ModelRow(props) {
			const { model, position, t, disabled } = props;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: ModelsSection_module_css_default["modelEntry"],
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: ModelsSection_module_css_default["modelRow"],
					children: [
						["id", "name"].map((field) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "text",
							value: typeof model[field] === "string" ? model[field] : "",
							placeholder: t(field === "id" ? "modelId" : "modelName"),
							"aria-label": `${t(field === "id" ? "modelId" : "modelName")} ${String(position)}`,
							disabled,
							onChange: (event) => {
								const value = event.target.value;
								props.onFieldChange(field, field === "name" && value === "" ? void 0 : value);
							},
							onBlur: field === "id" ? (event) => props.onIdBlur?.(event.target.value) : void 0
						}, field)),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: ModelsSection_module_css_default["iconButton"],
							"aria-label": `${t("modelAdvanced")} ${String(position)}`,
							"aria-expanded": props.expanded,
							title: t("modelAdvanced"),
							onClick: props.onToggle,
							children: props.expanded ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronDownOutlineRegular, {}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconChevronRightOutlineRegular, {})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: `${ModelsSection_module_css_default["iconButton"]} ${ModelsSection_module_css_default["iconButtonDanger"]}`,
							"aria-label": `${t("removeModel")} ${String(position)}`,
							title: t("removeModel"),
							disabled,
							onClick: props.onRemove,
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconTrashOutlineRegular, { size: 14 })
						})
					]
				}), props.expanded ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: ModelsSection_module_css_default["modelAdvanced"],
					children: [["contextWindow", "maxTokens"].map((field) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: ModelsSection_module_css_default["modelField"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["modelFieldLabel"],
							children: t(field)
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "text",
							inputMode: "numeric",
							value: props[field].value,
							placeholder: props[field].placeholder,
							"aria-label": `${t(field)} ${String(position)}`,
							disabled,
							onChange: (event) => {
								props[field].onChange(event.target.value);
							},
							onBlur: props[field].onBlur
						})]
					}, field)), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelInputTypes, {
						model,
						field: props.inputField,
						position,
						fallback: props.inputFallback,
						disabled: disabled || props.inputLoading === true,
						t,
						onChange: props.onChange
					})]
				}) : null]
			});
		}
		//#endregion
		//#region src/client/DeepSeekModelsEditor.tsx
		/**
		* Curated editor for the direct DeepSeek adapter's advisory model catalog.
		* The settings layer replaces `models` as one array, so the parent supplies
		* the effective inherited rows until the first edit materializes a user
		* override; reset removes that override instead of copying defaults into it.
		*/
		/** Row index encoded in an editing-buffer key. */
		function rowOf(key) {
			return Number(key.slice(0, key.indexOf(":")));
		}
		/** Accepted capacity spellings: a decimal count with an optional K/M suffix. */
		const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i;
		/** Decimal suffix scales — `1M` is 1000K, matching how model capacities are quoted. */
		const CAPACITY_SCALE = {
			k: 1e3,
			m: 1e6
		};
		/**
		* Read a typed capacity, so a user can write `256K` or `1M` instead of counting
		* zeroes. The stored value stays a plain token count.
		* @param text - raw field text.
		* @returns the count; `undefined` when blank (inherit), `NaN` when unreadable
		* (rejected by {@link validateDeepSeekModels} before any write).
		*/
		function parseCapacity(text) {
			const trimmed = text.trim();
			if (trimmed.length === 0) return void 0;
			const match = CAPACITY_PATTERN.exec(trimmed);
			if (match === null) return NaN;
			const suffix = match[2]?.toLowerCase();
			const scale = suffix === "k" || suffix === "m" ? CAPACITY_SCALE[suffix] : 1;
			const scaled = Number(match[1]) * scale;
			const rounded = Math.round(scaled);
			return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled;
		}
		/**
		* Spell a stored count back in the shortest form that survives a round trip
		* through {@link parseCapacity}; a count that is not a whole number of
		* thousands stays written out.
		* @param value - stored capacity.
		* @returns the field text.
		*/
		function formatCapacity(value) {
			if (!Number.isInteger(value) || value <= 0) return String(value);
			if (value % CAPACITY_SCALE.m === 0) return `${String(value / CAPACITY_SCALE.m)}M`;
			if (value % CAPACITY_SCALE.k === 0) return `${String(value / CAPACITY_SCALE.k)}K`;
			return String(value);
		}
		/** Convert a schema-validated catalog value into records without dropping hidden fields. */
		function modelDrafts(value) {
			if (!Array.isArray(value)) return [];
			return value.map((entry) => typeof entry === "object" && entry !== null && !Array.isArray(entry) ? entry : {});
		}
		/**
		* Validate adapter constraints that the serialized schema cannot express.
		* @param value - user-owned `models` value, or undefined while inherited.
		* @returns the first invalid row, or undefined when the adapter will accept it.
		*/
		function validateDeepSeekModels(value) {
			if (value === void 0) return void 0;
			const models = modelDrafts(value);
			const seen = /* @__PURE__ */ new Set();
			for (const [index, model] of models.entries()) {
				const id = model["id"];
				const trimmed = typeof id === "string" ? id.trim() : void 0;
				if (trimmed === void 0 || trimmed.length === 0) return {
					index,
					key: "modelIdRequired"
				};
				if (seen.has(trimmed)) return {
					index,
					key: "modelIdDuplicate"
				};
				seen.add(trimmed);
				const name = model["name"];
				if (name !== void 0 && (typeof name !== "string" || name.length === 0)) return {
					index,
					key: "modelNameInvalid"
				};
				const contextWindow = model["contextWindow"];
				if (contextWindow !== void 0 && (typeof contextWindow !== "number" || !Number.isInteger(contextWindow) || contextWindow <= 0)) return {
					index,
					key: "modelContextInvalid"
				};
				const maxTokens = model["maxTokens"];
				if (maxTokens !== void 0 && (typeof maxTokens !== "number" || !Number.isInteger(maxTokens) || maxTokens <= 0)) return {
					index,
					key: "modelMaxTokensInvalid"
				};
			}
		}
		/**
		* Render the direct DeepSeek adapter's model catalog: id and display name on
		* each row, capacities and input types behind the row's own disclosure.
		* @param props - effective rows plus the array-level override actions.
		* @returns the catalog editor.
		*/
		function DeepSeekModelsEditor(props) {
			const [editing, setEditing] = (0, react.useState)(() => /* @__PURE__ */ new Map());
			const [expanded, setExpanded] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const update = (index, key, value) => {
				const next = props.models.map((model, at) => {
					const copy = { ...model };
					if (at !== index) return copy;
					if (value === void 0) Reflect.deleteProperty(copy, key);
					else copy[key] = value;
					return copy;
				});
				props.onChange(next);
			};
			const remove = (index) => {
				setEditing((current) => {
					const next = /* @__PURE__ */ new Map();
					for (const [key, text] of current) {
						const at = rowOf(key);
						if (at === index) continue;
						next.set(at > index ? key.replace(/^\d+/, String(at - 1)) : key, text);
					}
					return next;
				});
				setExpanded((current) => {
					const next = /* @__PURE__ */ new Set();
					for (const at of current) {
						if (at === index) continue;
						next.add(at > index ? at - 1 : at);
					}
					return next;
				});
				props.onChange(props.models.filter((_model, at) => at !== index).map((model) => ({ ...model })));
			};
			const reset = () => {
				setEditing(/* @__PURE__ */ new Map());
				setExpanded(/* @__PURE__ */ new Set());
				props.onReset();
			};
			const toggle = (index) => {
				setExpanded((current) => {
					const next = new Set(current);
					if (!next.delete(index)) next.add(index);
					return next;
				});
			};
			/** The field's text: its live keystrokes, else the stored count spelled short. */
			const capacityText = (model, index, field) => {
				const typed = editing.get(`${String(index)}:${field}`);
				if (typed !== void 0) return typed;
				const value = model[field];
				return typeof value === "number" ? formatCapacity(value) : "";
			};
			const settleCapacity = (index, field) => {
				const key = `${String(index)}:${field}`;
				const typed = editing.get(key);
				if (typed === void 0) return;
				const parsed = parseCapacity(typed);
				if (parsed !== void 0 && Number.isNaN(parsed)) return;
				setEditing((current) => {
					const next = new Map(current);
					next.delete(key);
					return next;
				});
			};
			const capacityInput = (model, index, field, fallback) => ({
				value: capacityText(model, index, field),
				placeholder: fallback === void 0 ? props.t(field === "contextWindow" ? "contextWindowPlaceholder" : "maxTokensPlaceholder") : formatCapacity(fallback),
				onChange: (text) => {
					setEditing((current) => new Map(current).set(`${String(index)}:${field}`, text));
					update(index, field, parseCapacity(text));
				},
				onBlur: () => {
					settleCapacity(index, field);
				}
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: ModelsSection_module_css_default["modelCatalog"],
				"aria-label": props.t("models"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["modelListHead"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ModelsSection_module_css_default["modelCatalogHeading"],
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ModelsSection_module_css_default["modelCatalogTitle"],
								children: props.t("models")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ModelsSection_module_css_default["modelCatalogMeta"],
								children: props.overridden ? props.t("modelsCustomized") : props.t("modelsInherited")
							})]
						}), props.overridden ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: ModelsSection_module_css_default["linkButton"],
							disabled: props.disabled,
							onClick: reset,
							children: props.t("resetModels")
						}) : null]
					}),
					props.models.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["modelEmpty"],
						children: props.t("modelsEmpty")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: ModelsSection_module_css_default["modelList"],
						children: props.models.map((model, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelRow, {
							model,
							position: index + 1,
							inputField: "inputModalities",
							expanded: expanded.has(index),
							disabled: props.disabled,
							t: props.t,
							contextWindow: capacityInput(model, index, "contextWindow", props.defaultContextWindow),
							maxTokens: capacityInput(model, index, "maxTokens", props.defaultMaxTokens),
							onFieldChange: (field, value) => {
								update(index, field, value);
							},
							onIdBlur: (value) => {
								const trimmed = value.trim();
								if (trimmed !== value) update(index, "id", trimmed);
							},
							onChange: (next) => {
								props.onChange(props.models.map((row, at) => at === index ? next : row));
							},
							onToggle: () => {
								toggle(index);
							},
							onRemove: () => {
								remove(index);
							}
						}, index))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: ModelsSection_module_css_default["addModelButton"],
						disabled: props.disabled,
						onClick: () => {
							props.onChange([...props.models.map((model) => ({ ...model })), { id: "" }]);
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, { size: 14 }), props.t("addModel")]
					})
				]
			});
		}
		//#endregion
		//#region src/client/ModelListEditor.tsx
		/**
		* The model list of one pi-ai provider profile, plus the action that asks the
		* provider what it serves.
		*
		* The list is the profile's `models` array as the card holds it: an empty list
		* means "serve this route's built-in catalog", and any entry replaces that
		* catalog, so a row is only ever added deliberately. Fetching asks the endpoint
		* **the form currently shows** — including a key typed but not yet saved — so
		* adding a provider is one pass instead of save-then-return; the reply is
		* candidates the user picks from, never configuration written behind them.
		*
		* A provider that cannot be interrogated (an unreachable endpoint, a protocol
		* with no readable listing) is not a dead end: the failure is shown next to the
		* rows the user can still fill in by hand.
		*/
		/** A row's text field, or the empty string when unset or not a string. */
		function textOf(model, key) {
			const value = model[key];
			return typeof value === "string" ? value : "";
		}
		/** A row's numeric field, or `undefined` when unset or not a number. */
		function numberOf(model, key) {
			const value = model[key];
			return typeof value === "number" ? value : void 0;
		}
		/**
		* What an empty capacity field is worth, shown as its placeholder so a row left
		* blank does not read as a model with no capacity at all.
		*
		* The magnitudes are the adapter's own route-level fallbacks (`llm-pi-ai`'s
		* `defaultContextWindow` and `defaultMaxTokens`), spelled the way a person
		* would say them. They are a hint, not a mirror: this page counts `K` as 1000,
		* so typing `256K` stores 256000 while leaving the field blank keeps the
		* adapter's 262144. A deployment that overrides those defaults is not
		* reflected here — nothing on this page can read them.
		*/
		const CAPACITY_HINT = {
			contextWindow: "256K",
			maxTokens: "32K"
		};
		/**
		* Spell a stored count for a field that may be unset. The spelling itself is
		* {@link formatCapacity}, shared with the DeepSeek catalog editor so both
		* surfaces read and write one K/M vocabulary.
		* @param value - stored capacity, or `undefined` for an unset field.
		* @returns the field text, empty when unset.
		*/
		function capacitySpelling(value) {
			return value === void 0 ? "" : formatCapacity(value);
		}
		/** Adopt a candidate, preserving disclosed capacities and input types. */
		function adopt(candidate) {
			return {
				id: candidate.id,
				...candidate.name === void 0 ? {} : { name: candidate.name },
				...candidate.contextWindow === void 0 ? {} : { contextWindow: candidate.contextWindow },
				...candidate.maxTokens === void 0 ? {} : { maxTokens: candidate.maxTokens },
				...candidate.inputModalities === void 0 ? {} : { input: [...candidate.inputModalities] }
			};
		}
		/**
		* Render the model list with its fetch action.
		* @param props - the drafted rows, probe target, wire face, and copy.
		* @returns the model-list editor.
		*/
		function ModelListEditor(props) {
			const { models, onChange, probe, operations, t, onBusyChange } = props;
			const { catalogProvider } = props;
			const save = operations.providerSave;
			const seenAccess = (0, react.useRef)(save?.access());
			const knownOwner = (0, react.useRef)(seenAccess.current?.ownerKey ?? null);
			const closed = (0, react.useRef)(false), alive = (0, react.useRef)(true), epoch = (0, react.useRef)(0), fetchId = (0, react.useRef)(0);
			const [accessVersion, setAccessVersion] = (0, react.useState)(0);
			const requestGuard = () => {
				if (closed.current) return;
				const generation = epoch.current;
				try {
					const owner = save?.capture();
					if (owner && knownOwner.current && owner.ownerKey !== knownOwner.current) return;
					return () => {
						if (!alive.current || closed.current || epoch.current !== generation) return false;
						try {
							if (owner) save.check(owner);
							return true;
						} catch {
							return false;
						}
					};
				} catch {
					return;
				}
			};
			const disabled = props.disabled || requestGuard() === void 0;
			const [busy, setBusy] = (0, react.useState)(false);
			(0, react.useEffect)(() => {
				onBusyChange(busy);
			}, [busy, onBusyChange]);
			const [failure, setFailure] = (0, react.useState)(void 0);
			const [inheritedCatalog, setInheritedCatalog] = (0, react.useState)(void 0);
			(0, react.useEffect)(() => {
				if (catalogProvider === void 0) return;
				const allowed = requestGuard();
				if (!allowed) return;
				let current = true;
				operations.discoverModels(probe.settingsNs, { provider: catalogProvider }).then((answer) => {
					if (!current || !allowed()) return;
					setInheritedCatalog({
						provider: catalogProvider,
						models: answer.kind === "found" ? answer.models : []
					});
					setFailure(answer.kind === "refused" ? answer.message : void 0);
				}).catch(() => {
					if (current && allowed()) setFailure(t("saveUnavailable"));
				});
				return () => {
					current = false;
				};
			}, [
				catalogProvider,
				operations,
				probe.settingsNs,
				accessVersion
			]);
			const catalog = inheritedCatalog?.provider === catalogProvider ? inheritedCatalog?.models : void 0;
			const inputDefaults = (0, react.useMemo)(() => new Map(catalog?.map((model) => [model.id, model.inputModalities])), [catalog]);
			const [candidates, setCandidates] = (0, react.useState)(void 0);
			const [picked, setPicked] = (0, react.useState)(/* @__PURE__ */ new Set());
			const [candidateQuery, setCandidateQuery] = (0, react.useState)("");
			const [expanded, setExpanded] = (0, react.useState)(/* @__PURE__ */ new Set());
			const [editing, setEditing] = (0, react.useState)(/* @__PURE__ */ new Map());
			(0, react.useEffect)(() => {
				alive.current = true;
				const synchronize = () => {
					const next = save?.access(), previous = seenAccess.current;
					if (next?.allowed === previous?.allowed && next?.ownerKey === previous?.ownerKey && next?.generation === previous?.generation) return;
					seenAccess.current = next;
					epoch.current++;
					if (next?.ownerKey && knownOwner.current && next.ownerKey !== knownOwner.current) {
						closed.current = true;
						setEditing(/* @__PURE__ */ new Map());
						setExpanded(/* @__PURE__ */ new Set());
					}
					if (next?.ownerKey) knownOwner.current = next.ownerKey;
					setCandidates(void 0);
					setPicked(/* @__PURE__ */ new Set());
					setCandidateQuery("");
					setInheritedCatalog(void 0);
					setFailure(void 0);
					setBusy(false);
					setAccessVersion((value) => value + 1);
				};
				const stop = save?.subscribe(synchronize);
				synchronize();
				return () => {
					stop?.();
					alive.current = false;
					epoch.current++;
				};
			}, [save]);
			/** Buffer key for one capacity field; the row half moves when rows do. */
			const bufferKey = (index, field) => `${String(index)}:${field}`;
			const editCapacity = (index, field, text) => {
				setEditing((current) => new Map(current).set(bufferKey(index, field), text));
				patch(index, { [field]: parseCapacity(text) });
			};
			/** What a capacity field shows: the buffer while typing, else the stored count. */
			const capacityText = (model, index, field) => editing.get(bufferKey(index, field)) ?? capacitySpelling(numberOf(model, field));
			/** Drop one row's entries and shift the rows after it down, in one pass. */
			const reindexOnRemove = (current, index) => {
				const next = /* @__PURE__ */ new Map();
				for (const [key, value] of current) {
					const at = Number(key.slice(0, key.indexOf(":")));
					if (at === index) continue;
					next.set(at > index ? key.replace(/^\d+/, String(at - 1)) : key, value);
				}
				return next;
			};
			const toggleExpanded = (index) => {
				setExpanded((current) => {
					const next = new Set(current);
					if (!next.delete(index)) next.add(index);
					return next;
				});
			};
			const patch = (index, next) => {
				onChange(models.map((model, at) => {
					if (at !== index) return model;
					const cleared = new Set(Object.entries(next).filter(([, value]) => value === void 0 || value === "").map(([key]) => key));
					return Object.fromEntries(Object.entries({
						...model,
						...next
					}).filter(([key]) => !cleared.has(key)));
				}));
			};
			const fetchModels = async () => {
				const allowed = requestGuard();
				if (disabled || !allowed) return;
				const id = ++fetchId.current;
				const current = () => id === fetchId.current && allowed();
				setBusy(true);
				setFailure(void 0);
				try {
					const answer = await operations.discoverModels(probe.settingsNs, {
						...probe.provider === void 0 ? {} : { provider: probe.provider },
						...probe.baseURL === void 0 || probe.baseURL.length === 0 ? {} : { baseURL: probe.baseURL },
						...probe.api === void 0 ? {} : { api: probe.api },
						...probe.apiKey === void 0 ? {} : { apiKey: probe.apiKey }
					});
					if (!current()) return;
					if (answer.kind === "refused") {
						setFailure(answer.message);
						return;
					}
					const found = answer.models;
					if (catalogProvider !== void 0) setInheritedCatalog({
						provider: catalogProvider,
						models: found
					});
					if (found.length === 0) {
						setFailure(t("fetchEmpty"));
						return;
					}
					const known = new Set(models.map((model) => textOf(model, "id")));
					setCandidateQuery("");
					setCandidates(found);
					setPicked(new Set(found.filter((model) => !known.has(model.id)).map((model) => model.id)));
				} catch {
					if (current()) setFailure(t("saveUnavailable"));
				} finally {
					if (current()) setBusy(false);
				}
			};
			const closePicker = () => {
				setCandidates(void 0);
				setPicked(/* @__PURE__ */ new Set());
				setCandidateQuery("");
			};
			const adoptPicked = () => {
				if (disabled || !requestGuard()?.()) return;
				/* v8 ignore next -- the dialog only renders with candidates loaded */
				if (candidates === void 0) return;
				const byId = new Map(models.map((model) => [textOf(model, "id"), model]));
				for (const candidate of candidates) {
					if (!picked.has(candidate.id)) continue;
					byId.set(candidate.id, byId.get(candidate.id) ?? adopt(candidate));
				}
				onChange([...byId.values()]);
				closePicker();
			};
			const toggle = (id) => {
				setPicked((current) => {
					const next = new Set(current);
					if (!next.delete(id)) next.add(id);
					return next;
				});
			};
			const activeCandidates = candidates ?? [];
			const normalizedCandidateQuery = candidateQuery.trim().toLowerCase();
			const visibleCandidates = normalizedCandidateQuery.length === 0 ? activeCandidates : activeCandidates.filter((candidate) => candidate.id.toLowerCase().includes(normalizedCandidateQuery) || candidate.name?.toLowerCase().includes(normalizedCandidateQuery) === true);
			const allVisibleCandidatesPicked = visibleCandidates.length > 0 && visibleCandidates.every((candidate) => picked.has(candidate.id));
			const toggleVisibleCandidates = () => {
				setPicked((current) => {
					if (visibleCandidates.every((candidate) => current.has(candidate.id))) return /* @__PURE__ */ new Set();
					const next = new Set(current);
					for (const candidate of visibleCandidates) next.add(candidate.id);
					return next;
				});
			};
			const askable = probe.provider !== void 0 || probe.baseURL !== void 0 && probe.baseURL.length > 0;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: ModelsSection_module_css_default["modelCatalog"],
				"aria-label": t("models"),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["modelListHead"],
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ModelsSection_module_css_default["modelCatalogHeading"],
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ModelsSection_module_css_default["modelCatalogTitle"],
									children: t("models")
								}), props.overridden === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ModelsSection_module_css_default["modelCatalogMeta"],
									children: props.overridden ? t("modelsCustomized") : t("modelsInherited")
								})]
							}),
							props.overridden === true && props.onReset !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: ModelsSection_module_css_default["linkButton"],
								disabled,
								onClick: props.onReset,
								children: t("resetModels")
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: ModelsSection_module_css_default["linkButton"],
								disabled: disabled || busy || !askable || props.probeBlocked !== void 0,
								title: props.probeBlocked !== void 0 ? t(props.probeBlocked) : askable ? void 0 : t("fetchNeedsBaseUrl"),
								onClick: () => {
									fetchModels();
								},
								children: busy ? t("fetching") : t("fetchModels")
							})
						]
					}),
					models.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["modelEmpty"],
						children: t("modelsEmpty")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: ModelsSection_module_css_default["modelList"],
						children: models.map((model, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelRow, {
							model,
							position: index + 1,
							inputField: "input",
							inputFallback: inputDefaults.get(textOf(model, "id")) ?? props.defaultInput,
							inputLoading: catalogProvider !== void 0 && catalog === void 0,
							expanded: expanded.has(index),
							disabled,
							t,
							contextWindow: {
								value: capacityText(model, index, "contextWindow"),
								placeholder: CAPACITY_HINT.contextWindow,
								onChange: (text) => {
									editCapacity(index, "contextWindow", text);
								}
							},
							maxTokens: {
								value: capacityText(model, index, "maxTokens"),
								placeholder: CAPACITY_HINT.maxTokens,
								onChange: (text) => {
									editCapacity(index, "maxTokens", text);
								}
							},
							onFieldChange: (field, value) => {
								patch(index, { [field]: value });
							},
							onChange: (next) => {
								onChange(models.map((row, at) => at === index ? next : row));
							},
							onToggle: () => {
								toggleExpanded(index);
							},
							onRemove: () => {
								onChange(models.filter((_model, at) => at !== index));
								setExpanded((current) => {
									const next = /* @__PURE__ */ new Set();
									for (const at of current) if (at < index) next.add(at);
									else if (at > index) next.add(at - 1);
									return next;
								});
								setEditing((current) => reindexOnRemove(current, index));
							}
						}, index))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
						type: "button",
						className: ModelsSection_module_css_default["addModelButton"],
						disabled,
						onClick: () => {
							onChange([...models, { id: "" }]);
						},
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, { size: 14 }), t("addModel")]
					}),
					failure !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: failure
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
						open: !disabled && candidates !== void 0,
						onClose: closePicker,
						title: t("fetchTitle"),
						closeLabel: t("close"),
						description: t("fetchDescription"),
						className: ModelsSection_module_css_default["fetchDialog"],
						footer: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							onClick: closePicker,
							children: t("cancel")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							onClick: adoptPicked,
							children: t("fetchAdopt")
						})] }),
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ModelsSection_module_css_default["candidateToolbar"],
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								className: `${ModelsSection_module_css_default["input"]} ${ModelsSection_module_css_default["candidateSearch"]}`,
								type: "search",
								value: candidateQuery,
								placeholder: t("fetchSearch"),
								"aria-label": t("fetchSearch"),
								onChange: (event) => {
									setCandidateQuery(event.target.value);
								}
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
								variant: "ghost",
								size: "sm",
								disabled: visibleCandidates.length === 0,
								onClick: toggleVisibleCandidates,
								children: t(allVisibleCandidatesPicked ? "fetchDeselectAll" : "fetchSelectAll")
							})]
						}), visibleCandidates.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: ModelsSection_module_css_default["candidateEmpty"],
							role: "status",
							children: t("fetchNoMatches")
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
							className: ModelsSection_module_css_default["candidateList"],
							children: visibleCandidates.map((candidate) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("li", {
								className: ModelsSection_module_css_default["candidate"],
								children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
									className: ModelsSection_module_css_default["candidateLabel"],
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "checkbox",
										checked: picked.has(candidate.id),
										onChange: () => {
											toggle(candidate.id);
										}
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: ModelsSection_module_css_default["candidateId"],
										title: candidate.name ?? candidate.id,
										children: candidate.id
									})]
								})
							}, candidate.id))
						})]
					})
				]
			});
		}
		//#endregion
		//#region src/client/useProviderSave.tsx
		/** Local editor state follows access events; only the original non-secret journal is recovered. */
		const released = (row) => !row || row.phase === "complete" || row.phase === "rejectedClosed";
		const failureKey = (reason) => {
			const key = reason instanceof Error ? reason.message : "";
			return [
				"saveUnavailable",
				"saveConflict",
				"saveUnknown",
				"saveSecureUnavailable",
				"saveMemberChanged"
			].includes(key) ? key : "saveUnknown";
		};
		function useProviderSave(operations, editor, t, onRecovered, lifecycle) {
			const save = operations.providerSave;
			const callbacks = (0, react.useRef)({
				onRecovered,
				lifecycle,
				t
			});
			callbacks.current = {
				onRecovered,
				lifecycle,
				t
			};
			const [initial] = (0, react.useState)(() => {
				const access = save?.access();
				try {
					if (!save) throw Error("saveUnavailable");
					const owner = save.capture(), row = save.read(owner);
					if (row && ![
						"complete",
						"prepareRejected",
						"rejectedClosed"
					].includes(row.phase) && row.editor !== editor) throw Error("saveConflict");
					return {
						access,
						owner,
						row: row?.phase === "complete" || row?.phase === "rejectedClosed" && row.editor !== editor ? null : row,
						error: void 0
					};
				} catch (reason) {
					return {
						access,
						owner: null,
						row: null,
						error: failureKey(reason)
					};
				}
			});
			const [record, setRecord] = (0, react.useState)(initial.row);
			const [error, setError] = (0, react.useState)(initial.error && t(initial.error));
			const [busy, setBusy] = (0, react.useState)(false);
			const [accessReady, setAccessReady] = (0, react.useState)(Boolean(initial.owner));
			const [ownerGeneration, setOwnerGeneration] = (0, react.useState)(initial.owner?.generation);
			const owner = (0, react.useRef)(initial.owner);
			const knownOwner = (0, react.useRef)(initial.access?.ownerKey ?? null);
			const seenAccess = (0, react.useRef)(initial.access);
			const alive = (0, react.useRef)(true), closed = (0, react.useRef)(false), token = (0, react.useRef)(0), inFlight = (0, react.useRef)(false);
			const confirmation = (0, react.useRef)(null);
			const current = (who, id) => {
				if (!alive.current || closed.current || !save || token.current !== id) return false;
				try {
					save.check(who);
					return true;
				} catch {
					return false;
				}
			};
			const confirmed = (who, id, row) => {
				const submitted = confirmation.current;
				if (!current(who, id) || !submitted || submitted.ownerKey !== who.ownerKey || submitted.operationId !== row.request.operationId) return;
				confirmation.current = null;
				submitted.confirm();
			};
			const refresh = async () => {
				if (!save || closed.current) return;
				const id = ++token.current;
				inFlight.current = true;
				owner.current = null;
				setAccessReady(false);
				setBusy(true);
				setError(void 0);
				let who;
				try {
					who = save.capture();
					if (knownOwner.current !== null && knownOwner.current !== who.ownerKey) throw Error("saveMemberChanged");
					knownOwner.current = who.ownerKey;
					const fresh = await save.refresh(who, callbacks.current.lifecycle?.namespace ?? record?.request.ns ?? "");
					if (!current(who, id)) return;
					let row = fresh.record;
					if (row && row.editor !== editor && !released(row)) throw Error("saveConflict");
					if (row?.editor !== editor) row = null;
					if (row && !["prepareRejected", "rejectedClosed"].includes(row.phase)) try {
						row = await save.query(who, row, (value) => confirmed(who, id, value));
					} catch (reason) {
						if (!current(who, id)) return;
						setError(callbacks.current.t(failureKey(reason)));
					}
					if (!current(who, id)) return;
					setRecord(row);
					if (released(row)) callbacks.current.lifecycle?.onFresh(fresh.namespace);
					owner.current = who;
					setOwnerGeneration(who.generation);
					setAccessReady(true);
				} catch (reason) {
					if (alive.current && token.current === id && !closed.current) setError(callbacks.current.t(failureKey(reason)));
				} finally {
					if (alive.current && token.current === id) {
						inFlight.current = false;
						setBusy(false);
					}
				}
			};
			const refreshRef = (0, react.useRef)(refresh);
			refreshRef.current = refresh;
			(0, react.useEffect)(() => {
				alive.current = true;
				if (!save) return () => {
					alive.current = false;
				};
				const synchronize = () => {
					const next = save.access(), previous = seenAccess.current;
					if (next?.allowed === previous?.allowed && next?.ownerKey === previous?.ownerKey && next?.generation === previous?.generation) return;
					seenAccess.current = next;
					token.current++;
					inFlight.current = false;
					owner.current = null;
					setAccessReady(false);
					setBusy(false);
					setError(callbacks.current.t("saveMemberChanged"));
					if (next?.ownerKey && knownOwner.current && next.ownerKey !== knownOwner.current) {
						closed.current = true;
						confirmation.current = null;
						setRecord(null);
						callbacks.current.lifecycle?.onOwnerChanged();
					}
					if (closed.current) return;
					if (next?.ownerKey) knownOwner.current = next.ownerKey;
					if (next?.allowed && next.ownerKey && next.generation) refreshRef.current();
				};
				const stop = save.subscribe(synchronize);
				synchronize();
				return () => {
					stop();
					alive.current = false;
					token.current++;
					confirmation.current = null;
				};
			}, [save]);
			const run = async (action) => {
				const who = owner.current;
				if (inFlight.current || closed.current || !save || !who) return;
				const id = ++token.current;
				inFlight.current = true;
				setBusy(true);
				setError(void 0);
				let submitted = record;
				try {
					save.check(who);
					const result = await action(who, id, (row) => {
						submitted = row;
					});
					if (current(who, id)) {
						setRecord(result);
						return result;
					}
				} catch (reason) {
					if (current(who, id)) {
						try {
							const latest = save.read(who);
							if (submitted && latest?.request.operationId === submitted.request.operationId) setRecord(latest);
						} catch {}
						setError(callbacks.current.t(failureKey(reason)));
					}
				} finally {
					if (alive.current && token.current === id) {
						inFlight.current = false;
						setBusy(false);
					}
				}
			};
			return {
				record,
				error,
				busy,
				accessReady,
				ownerGeneration,
				disabled: busy || Boolean(record && record.phase !== "rejectedClosed") || !accessReady,
				restoredDraft: initial.row?.editor === editor ? initial.row.draft : void 0,
				cancel: () => {
					closed.current = true;
					token.current++;
					confirmation.current = null;
					owner.current = null;
					setAccessReady(false);
				},
				start: (request, draft, key, onConfirmed) => run((who, id, publish) => save.start(who, editor, request, draft, key, (row) => {
					publish(row);
					confirmation.current = onConfirmed ? {
						ownerKey: who.ownerKey,
						operationId: row.request.operationId,
						confirm: onConfirmed
					} : null;
				}, (row) => confirmed(who, id, row))),
				controls: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
					error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "alert",
						children: error
					}) : null,
					record ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						role: "status",
						children: t(record.phase === "prepareRejected" ? "savePrepareRejected" : record.phase === "rejectedClosed" ? "saveRejectedClosed" : record.phase === "complete" ? record.pending?.requiresWrite ? "saveReceiptComplete" : "saveParametersComplete" : record.phase === "credentialSaved" ? record.pending?.requiresWrite ? "saveCredentialConfirmed" : "saveParametersPrepared" : "saveUnknown")
					}) : null,
					!accessReady && !closed.current && save?.access()?.allowed ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: busy,
						onClick: () => {
							refresh();
						},
						children: t("saveQuery")
					}) : null,
					record && accessReady && !["prepareRejected", "rejectedClosed"].includes(record.phase) ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: busy,
						onClick: () => {
							run((who, id) => save.query(who, record, (row) => confirmed(who, id, row)));
						},
						children: t("saveQuery")
					}) : null,
					record?.phase === "prepareRejected" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: busy || !accessReady,
						onClick: () => {
							run(async (who, id) => {
								const result = await save.recoverRejected(who, record);
								if (current(who, id) && record.editor === editor) callbacks.current.onRecovered?.(result.namespace, result.record);
								return result.record;
							});
						},
						children: t("saveRecoverRejected")
					}) : null,
					record?.phase === "credentialSaved" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						disabled: busy || !accessReady,
						onClick: () => {
							run((who) => save.activate(who, record));
						},
						children: t("saveActivate")
					}) : null
				] })
			};
		}
		//#endregion
		//#region src/client/protocol-label.ts
		/** The protocols this page names, keyed by their schema identifier. */
		const PROTOCOL_LABEL_KEYS = {
			"openai-completions": "protocolOpenAiCompletions",
			"openai-responses": "protocolOpenAiResponses",
			"anthropic-messages": "protocolAnthropicMessages"
		};
		/**
		* The picker text for one protocol identifier.
		* @param t - section copy.
		* @param protocol - the schema identifier of the protocol.
		* @returns the product name this page knows the protocol by; a protocol the
		* adapter adds before this page names it shows its identifier, the spelling
		* `settings.yaml` needs anyway.
		*/
		function protocolLabel(t, protocol) {
			const key = PROTOCOL_LABEL_KEYS[protocol];
			return key === void 0 ? protocol : t(key);
		}
		//#endregion
		//#region src/client/CustomProviderCard.tsx
		/** Creates a hand-declared pi-ai provider through the Host prepare/write/activate contract. */
		/** The settings namespace a hand-declared provider is written into. */
		const NS$1 = "llm-pi-ai";
		/** Route syntax shared with the existing provider directory. */
		const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
		function isHttpUrl(value) {
			try {
				const protocol = new URL(value).protocol;
				return protocol === "http:" || protocol === "https:";
			} catch {
				return false;
			}
		}
		/**
		* Render the custom-provider creation card.
		* @param props - existing routes, protocol choices, wire faces, and copy.
		* @returns the creation card.
		*/
		function CustomProviderCard(props) {
			const { protocols, operations, t, onBusyChange } = props;
			const [refreshedTaken, setTaken] = (0, react.useState)(null);
			const taken = refreshedTaken ?? props.taken;
			const [keyDraft, setKeyDraft] = (0, react.useState)("");
			const keyDraftVersion = (0, react.useRef)(0);
			const changeKeyDraft = (value) => {
				keyDraftVersion.current++;
				setKeyDraft(value);
			};
			const refreshNamespace = (fresh) => {
				setOpenedAt(fresh.revision);
				const providers = fresh.value?.providers;
				setTaken(providers && typeof providers === "object" ? Object.keys(providers) : []);
			};
			const save = useProviderSave(operations, "custom", t, (fresh) => {
				refreshNamespace(fresh);
				setFailure(void 0);
			}, {
				namespace: NS$1,
				onFresh: refreshNamespace,
				onOwnerChanged: () => {
					changeKeyDraft("");
					setRoute("");
					setDisplayName("");
					setBaseURL("");
					setProtocol("");
					setModels([]);
					setFailure(void 0);
				}
			});
			const restored = save.restoredDraft;
			const [openedAt, setOpenedAt] = (0, react.useState)(() => props.revision);
			const [route, setRoute] = (0, react.useState)(() => typeof restored?.route === "string" ? restored.route : "");
			const [displayName, setDisplayName] = (0, react.useState)(() => typeof restored?.displayName === "string" ? restored.displayName : "");
			const [baseURL, setBaseURL] = (0, react.useState)(() => typeof restored?.baseURL === "string" ? restored.baseURL : "");
			const [protocol, setProtocol] = (0, react.useState)(() => typeof restored?.protocol === "string" ? restored.protocol : protocols[0] ?? "");
			const [models, setModels] = (0, react.useState)(() => Array.isArray(restored?.models) ? restored.models : []);
			const busy = save.busy;
			const [listBusy, setListBusy] = (0, react.useState)(false);
			(0, react.useEffect)(() => {
				onBusyChange?.(busy || listBusy);
			}, [
				busy,
				listBusy,
				onBusyChange
			]);
			const [failure, setFailure] = (0, react.useState)(void 0);
			const disabled = props.readOnly || save.disabled;
			const profileDisabled = disabled;
			const routeInvalid = route.length > 0 && !ROUTE_PATTERN.test(route);
			const routeTaken = taken.includes(route);
			const normalizedBaseURL = baseURL.trim();
			const baseUrlInvalid = baseURL.length > 0 && !isHttpUrl(normalizedBaseURL);
			const modelFailure = validateDeepSeekModels(models);
			const keyFailure = apiKeyFailure(keyDraft);
			const keyValue = keyDraft.trim();
			const ready = route.length > 0 && !routeInvalid && !routeTaken && normalizedBaseURL.length > 0 && !baseUrlInvalid && models.length > 0 && modelFailure === void 0 && keyFailure === void 0;
			const hint = failure !== void 0 || ready || keyFailure !== void 0 || route.length === 0 || routeInvalid || routeTaken || baseUrlInvalid ? void 0 : normalizedBaseURL.length === 0 ? t("customNeedsBaseUrl") : modelFailure !== void 0 ? `${t("model")} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}` : t("customNeedsModels");
			const create = async () => {
				if (disabled) return;
				setFailure(void 0);
				const profile = {
					...displayName.length === 0 ? {} : { displayName },
					api: protocol,
					baseURL: normalizedBaseURL,
					models: models.map((model) => ({ ...model }))
				};
				const submittedVersion = keyDraftVersion.current;
				await save.start({
					ns: NS$1,
					settingsPath: ["providers", route],
					ops: [{
						op: "set",
						path: ["providers", route],
						value: profile
					}],
					expectedRevision: openedAt,
					rotateCredential: keyValue.length > 0
				}, {
					route,
					displayName,
					baseURL,
					protocol,
					models
				}, keyValue, () => {
					if (keyDraftVersion.current === submittedVersion) changeKeyDraft("");
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: ModelsSection_module_css_default["editor"],
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["field"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["fieldLabel"],
							children: t("customRoute")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "text",
							value: route,
							placeholder: "acme-gateway",
							"aria-label": t("customRoute"),
							disabled: profileDisabled,
							onChange: (event) => {
								setRoute(event.target.value);
							}
						})]
					}),
					routeInvalid || routeTaken ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: t(routeInvalid ? "customRouteInvalid" : "customRouteTaken")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: t("customRouteHint")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["field"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["fieldLabel"],
							children: t("customDisplayName")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "text",
							value: displayName,
							placeholder: route.length === 0 ? t("customDisplayName") : route,
							"aria-label": t("customDisplayName"),
							disabled: profileDisabled,
							onChange: (event) => {
								setDisplayName(event.target.value);
							}
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["field"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["fieldLabel"],
							children: t("baseUrl")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "text",
							value: baseURL,
							placeholder: t(protocol === "anthropic-messages" ? "customAnthropicBaseUrlPlaceholder" : "customBaseUrlPlaceholder"),
							"aria-label": t("baseUrl"),
							"aria-invalid": baseUrlInvalid,
							disabled: profileDisabled,
							onChange: (event) => {
								setBaseURL(event.target.value);
							}
						})]
					}),
					baseUrlInvalid ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: t("customBaseUrlInvalid")
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["field"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["fieldLabel"],
							children: t("customApi")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
							className: `${ModelsSection_module_css_default["input"]} ${ModelsSection_module_css_default["selectInput"]}`,
							value: protocol,
							"aria-label": t("customApi"),
							disabled: profileDisabled,
							onChange: (event) => {
								setProtocol(event.target.value);
							},
							children: protocols.map((choice) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
								value: choice,
								children: protocolLabel(t, choice)
							}, choice))
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["field"],
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ModelsSection_module_css_default["fieldLabel"],
								children: t("keyInput")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								className: ModelsSection_module_css_default["input"],
								type: "password",
								autoComplete: "new-password",
								value: keyDraft,
								placeholder: t("keyPlaceholder"),
								"aria-label": t("keyInput"),
								disabled,
								onChange: (event) => {
									changeKeyDraft(event.target.value);
								}
							}),
							keyFailure === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								className: ModelsSection_module_css_default["error"],
								children: t(keyFailure === "keyBlank" ? "keyBlankNew" : keyFailure)
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelListEditor, {
						models,
						onChange: setModels,
						probe: {
							settingsNs: NS$1,
							baseURL: normalizedBaseURL,
							api: protocol,
							...keyValue.length === 0 ? {} : { apiKey: keyValue }
						},
						probeBlocked: baseUrlInvalid ? "customBaseUrlInvalid" : keyFailure === "keyBlank" ? "keyBlankNew" : keyFailure,
						operations,
						t,
						disabled: profileDisabled,
						onBusyChange: setListBusy
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: t("saveNoVerification")
					}),
					save.controls,
					failure !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: failure
					}) : null,
					hint === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: hint
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(EditorFooter, {
						t,
						busy,
						submitDisabled: disabled || !ready,
						submitLabelKey: "create",
						submitBusyLabelKey: "creating",
						onCancel: () => {
							changeKeyDraft("");
							save.cancel();
							props.onClose(save.record?.phase === "complete");
						},
						onSubmit: () => {
							create();
						}
					})
				]
			});
		}
		//#endregion
		//#region src/client/store.ts
		/**
		* Any route key walks a dict schema to the same profile node, so the lookup
		* names one that cannot collide with a configured route.
		*/
		const PROBE_ROUTE = "\0probe";
		/** Explicit Host capability; legacy account route compatibility does not classify other IDs. */
		function isManagedProvider(entry) {
			return entry.configurationMode === "managed" || entry.provider === "deepseek-account";
		}
		/**
		* Join declared configurable providers with the currently registered routes.
		* @param registered - live provider routes in registration order.
		* @param directory - declared configurable providers in declaration order.
		* @returns account and official routes first, then other routes in their original order.
		*/
		function joinProviderDirectory(registered, directory) {
			const active = new Set(registered.map((provider) => provider.id));
			const declared = new Set(directory.map((entry) => entry.provider));
			const rows = directory.map((entry) => ({
				provider: entry.provider,
				...entry.configurationMode === "managed" ? { configurationMode: "managed" } : {},
				displayName: entry.displayName,
				settingsNs: entry.settingsNs,
				settingsPath: [...entry.settingsPath],
				active: active.has(entry.provider),
				...entry.declared === void 0 ? {} : { declared: entry.declared },
				...entry.error === void 0 ? {} : { error: entry.error }
			}));
			for (const provider of registered) {
				if (declared.has(provider.id)) continue;
				rows.push({
					provider: provider.id,
					displayName: provider.name,
					settingsNs: "",
					settingsPath: [],
					active: true
				});
			}
			return rows.toSorted((left, right) => (left.provider === "deepseek-account" ? 0 : left.provider === "deepseek-official" ? 1 : 2) - (right.provider === "deepseek-account" ? 0 : right.provider === "deepseek-official" ? 1 : 2));
		}
		/**
		* Derive the conventional credential reference for a provider route: the v1
		* page never asks for an environment-variable name, so a typed key stores
		* under this derived reference and the profile records it as `apiKeyEnv`.
		* @param provider - provider route id (e.g. `anthropic`, `minimax-cn`).
		* @returns the derived reference name (e.g. `MINIMAX_CN_API_KEY`).
		*/
		function deriveKeyRef(provider) {
			return `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
		}
		/**
		* The wire protocols a hand-declared route may name, read out of the owning
		* namespace's own schema. This stays a schema read rather than a wire field so
		* the choices the page offers cannot drift from the ones the adapter accepts:
		* both come from the same `Config`.
		* @param namespace - the namespace view whose schema declares the profile shape.
		* @param schema - settings schema operations.
		* @returns the protocol identifiers, or an empty list when the schema has none.
		*/
		function protocolChoices(namespace, schema) {
			if (namespace === void 0) return [];
			const list = schema.nodeAtPath(schema.rehydrate(namespace.schema), [
				"providers",
				PROBE_ROUTE,
				"api"
			]);
			if (list?.type !== "union" || list.list === void 0) return [];
			return list.list.map((entry) => entry.value).filter((value) => typeof value === "string");
		}
		/** The credential reference a resolved profile names (its `apiKeyEnv` field). */
		function apiKeyEnvOf(namespace, path, schema) {
			if (namespace === void 0) return void 0;
			const profile = schema.getPath(namespace.value, path);
			if (typeof profile !== "object" || profile === null) return void 0;
			const ref = profile.apiKeyEnv;
			return typeof ref === "string" && ref.length > 0 ? ref : void 0;
		}
		/** The models settings page controller (one per settings surface). */
		var ModelsSettingsStore = class {
			ctx;
			schema;
			describeFace;
			/** The snapshot the section renders from (uSES-safe store). */
			store = (0, _deepseek_ai_dsh_client_store.createSnapshotStore)({
				status: "idle",
				ownerKey: null,
				accessCurrent: false,
				error: null,
				credentialError: null,
				writable: false,
				managedAccount: false,
				rows: [],
				namespaces: /* @__PURE__ */ new Map()
			});
			/** Latest load wins; an older response never overwrites a newer one. */
			generation = 0;
			access;
			refreshSettings = false;
			/**
			* @param ctx - the page plugin's context, whose `remote.llm` and
			* `remote.credentials` namespaces carry the directory and credential reads.
			* @param schema - settings-owned schema and immutable path operations.
			* @param describeFace - the shared mirror's describe face (namespace views and writability).
			*/
			constructor(ctx, schema, describeFace) {
				this.ctx = ctx;
				this.schema = schema;
				this.describeFace = describeFace;
			}
			/**
			* Invalidate identity-scoped facts immediately and refresh an already-open surface.
			* @returns nothing; transient null owners preserve only the editor identity.
			*/
			syncAccess() {
				const next = this.readAccess();
				const previous = this.access;
				if (previous?.allowed === next.allowed && previous.ownerKey === next.ownerKey && previous.generation === next.generation) return;
				this.access = { ...next };
				this.generation += 1;
				this.refreshSettings ||= previous !== void 0;
				const loaded = this.store.getSnapshot().status !== "idle";
				this.store.update((state) => {
					state.ownerKey = next.ownerKey ?? state.ownerKey;
					state.accessCurrent = false;
					state.writable = false;
					state.rows = [];
					state.namespaces = /* @__PURE__ */ new Map();
					state.credentialError = null;
					state.managedAccount = false;
					state.error = null;
					if (loaded) state.status = "loading";
				});
				if (loaded && next.allowed && next.ownerKey !== null) this.load();
			}
			readAccess() {
				return this.ctx.uiWorkspace.directoryAccess.getSnapshot();
			}
			current(generation, access) {
				const next = this.readAccess();
				return generation === this.generation && next.allowed && next.ownerKey !== null && next.ownerKey === access.ownerKey && next.generation === access.generation;
			}
			/**
			* Refresh the whole page snapshot: the provider directory and the mirror's
			* settings answer in parallel, then one batched credential describe over
			* every referenced ref. Provider failure or absence of an initial settings
			* answer keeps the last good rows within the same confirmed generation.
			* An identity change clears facts and requires a successful fresh settings read.
			* @returns nothing; the snapshot carries the outcome.
			*/
			async load() {
				const access = this.readAccess();
				if (this.access?.allowed !== access.allowed || this.access.ownerKey !== access.ownerKey || this.access.generation !== access.generation) {
					this.syncAccess();
					if (this.store.getSnapshot().status !== "idle") return;
				}
				if (!access.allowed || access.ownerKey === null) {
					this.store.update((state) => {
						if (state.status === "idle") state.status = "loading";
					});
					return;
				}
				const generation = ++this.generation;
				const refreshSettings = this.refreshSettings;
				this.store.update((s) => {
					s.status = "loading";
					s.error = null;
				});
				const directory = await Promise.all([
					this.ctx.remote.llm.listProviders(),
					this.ctx.remote.llm.listConfigurableProviders(),
					refreshSettings ? this.ctx.configForms.refresh() : this.describeFace.ensure()
				]).catch(() => void 0);
				if (!this.current(generation, access)) return;
				if (!directory) {
					this.failLoad(generation, "");
					return;
				}
				const [registered, declared] = directory;
				if (!registered.ok) {
					this.failLoad(generation, registered.error.message);
					return;
				}
				if (!declared.ok) {
					this.failLoad(generation, declared.error.message);
					return;
				}
				const mirrored = this.describeFace.getSnapshot();
				if (mirrored.view === void 0 || refreshSettings && mirrored.error !== null) {
					this.failLoad(generation, mirrored.error ?? "settings are unavailable in this browser");
					return;
				}
				const providers = joinProviderDirectory(registered.value, declared.value);
				const managedAccount = providers.some(isManagedProvider);
				const writable = mirrored.view.writable;
				const views = mirrored.view.namespaces;
				const namespaces = new Map(views.map((view) => [view.ns, view]));
				const rows = providers.map((entry) => {
					const namespace = namespaces.get(entry.settingsNs);
					return {
						entry,
						configured: namespace !== void 0 && (entry.settingsPath.length === 0 || this.schema.getPath(namespace.value, entry.settingsPath) !== void 0),
						removable: namespace !== void 0 && entry.settingsPath.length > 0 && this.schema.hasPath(namespace.user, entry.settingsPath) && !this.schema.hasPath(namespace.base, entry.settingsPath),
						apiKeyEnv: isManagedProvider(entry) ? void 0 : apiKeyEnvOf(namespace, entry.settingsPath, this.schema),
						credential: void 0
					};
				});
				if (managedAccount) {
					const catalog = await this.ctx.remote.session.modelCatalog().catch(() => void 0);
					if (!this.current(generation, access)) return;
					for (const row of rows) if (isManagedProvider(row.entry)) row.accountAvailable = catalog?.ok === true && !(catalog.value.failures ?? []).some((failure) => failure.id === row.entry.provider) && catalog.value.groups.some((group) => group.id === row.entry.provider && group.models.length > 0);
				}
				if (!this.current(generation, access)) return;
				const refs = [...new Set(rows.filter((row) => !isManagedProvider(row.entry)).map((row) => row.apiKeyEnv ?? deriveKeyRef(row.entry.provider)))];
				let credentials = {};
				let credentialError = null;
				if (refs.length > 0) {
					const response = await this.ctx.remote.credentials.describe(refs).catch(() => void 0);
					if (!this.current(generation, access)) return;
					if (response?.ok) credentials = response.value;
					else credentialError = response?.error.message ?? "credentials unavailable";
				}
				if (!this.current(generation, access)) return;
				this.refreshSettings = false;
				this.store.update((s) => {
					s.ownerKey = access.ownerKey;
					s.accessCurrent = true;
					s.status = "ready";
					s.error = null;
					s.credentialError = credentialError;
					s.writable = writable;
					s.managedAccount = managedAccount;
					s.rows = rows.map((row) => {
						if (isManagedProvider(row.entry)) return row;
						const named = row.apiKeyEnv === void 0 ? void 0 : credentials[row.apiKeyEnv];
						const derived = row.apiKeyEnv !== void 0 ? void 0 : credentials[deriveKeyRef(row.entry.provider)];
						return {
							...row,
							...named === void 0 ? {} : { credential: named },
							...derived === void 0 ? {} : { derivedCredential: derived }
						};
					});
					s.namespaces = namespaces;
				});
			}
			/** Publish one load's failure text, unless a newer load already took over. */
			failLoad(generation, message) {
				if (generation !== this.generation) return;
				this.store.update((s) => {
					s.status = "error";
					s.error = message;
				});
			}
		};
		/**
		* Whether a joined row can serve model requests as it stands: the route is
		* registered with the adapter registry, and whatever credential its resolved
		* profile names is stored. A profile naming no reference authenticates through
		* the provider's own path (the Bedrock chain, Vertex ADC, a gateway that needs
		* nothing), as does a live route with no settings address at all, so neither
		* owes this page a key.
		* @param row - one joined provider row.
		* @returns whether the user already has this provider to talk to.
		*/
		function providerUsable(row) {
			if (!row.entry.active) return false;
			if (isManagedProvider(row.entry)) return row.accountAvailable === true;
			if (row.apiKeyEnv === void 0) return true;
			return row.credential?.configured === true;
		}
		/**
		* Project first-run readiness from the provider/settings/credential join used
		* by the Models page. The step exists to leave the user with a model to talk
		* to, so ANY usable provider ends it; only when none exists does the official
		* DeepSeek route — the one route the prompt can offer a key field for — decide
		* whether prompting can help. A missing official configurable-provider
		* declaration means the adapter is not repairable by navigating to Models.
		* @param state - current shared Models join snapshot.
		* @returns the onboarding state without reading a parallel fact source.
		*/
		function onboardingReadiness(state) {
			if ((state.status === "idle" || state.status === "loading") && state.rows.length === 0) return { kind: "loading" };
			if (state.status === "error") return {
				kind: "unavailable",
				reason: "load-failed"
			};
			if (!state.accessCurrent) return { kind: "loading" };
			if (state.rows.some(providerUsable)) return { kind: "provider-ready" };
			const row = state.rows.find((candidate) => candidate.entry.provider === "deepseek-official" && candidate.entry.settingsNs === "llm-deepseek" && candidate.entry.settingsPath.length === 0);
			if (row === void 0) return { kind: "adapter-absent" };
			if (!row.entry.active) return {
				kind: "unavailable",
				reason: "provider-inactive"
			};
			if (state.credentialError !== null || row.credential === void 0) return {
				kind: "unavailable",
				reason: "credentials-unavailable"
			};
			if (!state.writable) return {
				kind: "unavailable",
				reason: "settings-read-only"
			};
			if (!row.credential.writable) return {
				kind: "unavailable",
				reason: "credential-read-only"
			};
			return { kind: "credential-missing" };
		}
		//#endregion
		//#region src/client/ProviderEditor.tsx
		/** Existing provider editor over the original-operation settings save contract. */
		/** A user-section subtree as a plain draft object (absent → empty). */
		function draftAt(schema, namespace, path) {
			const subtree = schema.getPath(namespace.user, path);
			if (typeof subtree !== "object" || subtree === null || Array.isArray(subtree)) return {};
			return structuredClone(Object.fromEntries(Object.entries(subtree).filter(([key]) => [
				"baseURL",
				"displayName",
				"api",
				"models"
			].includes(key))));
		}
		/** Reapply only the editor's changed fields over a freshly read namespace. */
		function refreshedDraft(schema, namespace, path, ops) {
			let user = namespace.user && typeof namespace.user === "object" && !Array.isArray(namespace.user) ? namespace.user : {};
			for (const op of ops) user = op.op === "set" ? schema.setPath(user, op.path, op.value) : schema.deletePath(user, op.path);
			return draftAt(schema, {
				...namespace,
				user
			}, path);
		}
		/**
		* The minimal path ops carrying `after` over `before`, both as the card sees
		* them. Only keys the card observed are named; fields absent from both sides
		* produce no op, which is why edits are path-addressed rather than a rebuilt
		* section.
		* @param base - path of the edited subtree inside the user section.
		* @param before - the subtree as loaded, or undefined when it is new.
		* @param after - the subtree as edited.
		* @returns ordered set/unset ops; empty when nothing changed.
		*/
		function pathOps(base, before, after) {
			const previous = typeof before === "object" && before !== null && !Array.isArray(before) ? before : {};
			const ops = [];
			for (const [key, value] of Object.entries(after)) {
				if (JSON.stringify(previous[key]) === JSON.stringify(value)) continue;
				ops.push({
					op: "set",
					path: [...base, key],
					value
				});
			}
			for (const key of Object.keys(previous)) if (!(key in after)) ops.push({
				op: "unset",
				path: [...base, key]
			});
			return ops;
		}
		/** The editor layout the owning namespace selects. */
		function layoutOf(ns) {
			if (ns === "llm-deepseek") return "deepseek";
			if (ns === "llm-pi-ai") return "pi-ai";
			return "unknown";
		}
		/** The credential reference this profile resolves keys through. */
		function refFor(schema, namespace, path, _provider) {
			const profile = schema.getPath(namespace.value, path);
			const named = typeof profile === "object" && profile !== null ? profile.apiKeyEnv : void 0;
			return typeof named === "string" && named.length > 0 ? named : void 0;
		}
		/**
		* Render one provider's editing card.
		* @param props - the addressed profile plus wire faces and copy.
		* @returns the editor card.
		*/
		function ProviderEditor(props) {
			if (isManagedProvider(props)) {
				const rows = modelDrafts(props.schema.getPath(props.namespace.value, [...props.settingsPath, "models"]));
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: ModelsSection_module_css_default["editor"],
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: ModelsSection_module_css_default["editorHeader"],
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: ModelsSection_module_css_default["editorTitle"],
								children: props.displayName
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: ModelsSection_module_css_default["advancedHint"],
							children: props.t("managedDescription")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dl", { children: rows.map((model, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ModelsSection_module_css_default["field"],
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("dt", { children: typeof model.name === "string" ? model.name : props.t("model") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("dd", { children: typeof model.id === "string" ? model.id : "" })]
						}, index)) }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: ModelsSection_module_css_default["secondaryButton"],
							onClick: () => props.onClose(false),
							children: props.t("close")
						})
					]
				});
			}
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(EditableProviderEditor, { ...props });
		}
		function EditableProviderEditor(props) {
			const { schema, settingsPath, operations, t } = props;
			const [recoveredNamespace, setNamespace] = (0, react.useState)();
			const namespace = recoveredNamespace ?? props.namespace;
			const [keyDraft, setKeyDraft] = (0, react.useState)("");
			const keyDraftVersion = (0, react.useRef)(0);
			const changeKeyDraft = (value) => {
				keyDraftVersion.current++;
				setKeyDraft(value);
			};
			const save = useProviderSave(operations, JSON.stringify([namespace.ns, settingsPath]), t, (fresh, row) => {
				setNamespace(fresh);
				setCommittedOriginal(schema.getPath(fresh.user, settingsPath) === void 0 ? void 0 : draftAt(schema, fresh, settingsPath));
				setExpectedRevision(fresh.revision);
				setDraft(refreshedDraft(schema, fresh, settingsPath, row.request.ops));
				setFailure(void 0);
			}, {
				namespace: props.namespace.ns,
				onFresh: (fresh) => {
					setDraft((current) => refreshedDraft(schema, fresh, settingsPath, pathOps(settingsPath, committedOriginal, current)));
					setNamespace(fresh);
					setCommittedOriginal(schema.getPath(fresh.user, settingsPath) === void 0 ? void 0 : draftAt(schema, fresh, settingsPath));
					setExpectedRevision(fresh.revision);
				},
				onOwnerChanged: () => {
					changeKeyDraft("");
					setDraft({});
					setKeyState(void 0);
					setFailure(void 0);
				}
			});
			const [draft, setDraft] = (0, react.useState)(() => save.record?.phase === "rejectedClosed" ? refreshedDraft(schema, namespace, settingsPath, save.record.request.ops) : save.restoredDraft ?? draftAt(schema, namespace, settingsPath));
			const [keyState, setKeyState] = (0, react.useState)(void 0);
			const busy = save.busy;
			const [listBusy, setListBusy] = (0, react.useState)(false);
			const { onBusyChange } = props;
			(0, react.useEffect)(() => {
				onBusyChange?.(busy || listBusy);
			}, [
				busy,
				listBusy,
				onBusyChange
			]);
			const [failure, setFailure] = (0, react.useState)(void 0);
			const [committedOriginal, setCommittedOriginal] = (0, react.useState)(() => schema.getPath(namespace.user, settingsPath) === void 0 ? void 0 : draftAt(schema, namespace, settingsPath));
			const [expectedRevision, setExpectedRevision] = (0, react.useState)(() => namespace.revision);
			const root = (0, react.useMemo)(() => schema.rehydrate(namespace.schema), [namespace.schema, schema]);
			const node = (0, react.useMemo)(() => schema.nodeAtPath(root, settingsPath), [
				root,
				schema,
				settingsPath
			]);
			const fallback = schema.getPath(namespace.value, settingsPath);
			const disabled = props.readOnly || save.disabled;
			const layout = layoutOf(namespace.ns);
			const keyRef = refFor(schema, namespace, settingsPath, props.provider);
			const protocols = (0, react.useMemo)(() => layout === "pi-ai" ? protocolChoices(namespace, schema) : [], [
				layout,
				namespace,
				schema
			]);
			(0, react.useEffect)(() => {
				let stale = false;
				setKeyState(void 0);
				if (!keyRef || !save.accessReady || !operations.providerSave) return;
				let owner;
				try {
					owner = operations.providerSave.capture();
				} catch {
					return;
				}
				operations.describeCredential(keyRef).then((described) => {
					if (stale) return;
					try {
						operations.providerSave.check(owner);
					} catch {
						return;
					}
					setKeyState(described);
				});
				return () => {
					stale = true;
				};
			}, [
				operations,
				keyRef,
				save.accessReady,
				save.ownerGeneration
			]);
			const stringAt = (source, key) => {
				const value = schema.getPath(source, [key]);
				return typeof value === "string" && value.trim().length > 0 ? value : void 0;
			};
			const setField = (key, next) => {
				const value = next === void 0 || next.trim().length === 0 ? void 0 : next;
				setDraft((current) => value === void 0 ? schema.deletePath(current, [key]) : schema.setPath(current, [key], value));
			};
			const modelFailure = validateDeepSeekModels(schema.getPath(draft, ["models"]));
			const keyFailure = apiKeyFailure(keyDraft);
			const keyValue = keyDraft.trim();
			const shownKeyFailure = (props.credentialRequired === true && keyDraft.length > 0 && keyValue.length === 0 ? "keyRequired" : void 0) ?? keyFailure;
			const probeApi = stringAt(draft, "api") ?? stringAt(fallback, "api");
			const probeBaseURL = stringAt(draft, "baseURL") ?? stringAt(fallback, "baseURL");
			const probe = {
				settingsNs: namespace.ns,
				provider: props.provider,
				...probeBaseURL === void 0 ? {} : { baseURL: probeBaseURL },
				...probeApi === void 0 ? {} : { api: probeApi },
				...keyValue.length === 0 ? {} : { apiKey: keyValue }
			};
			/**
			* The write for this card, or a failure message. Every edit travels as
			* path ops against the STORED section: the draft comes from the redacted
			* descriptor, so a wholesale replace rebuilt from it could delete fields
			* outside the card. Ops name only the fields this card can see.
			*/
			const applyOnce = async () => {
				const ns = namespace.ns;
				const next = Object.fromEntries(Object.entries(draft).filter(([key]) => key !== "apiKeyEnv"));
				if (props.credentialOnly !== true) {
					const failure = validateDeepSeekModels(schema.getPath(next, ["models"]));
					/* v8 ignore next 3 -- unreachable from the card: the same failure disables submit */
					if (failure !== void 0) return `${t("model")} ${String(failure.index + 1)}: ${t(failure.key)}`;
				}
				/* v8 ignore next -- apply is only reachable from the rendered card, which required a resolved node */
				if (props.credentialOnly !== true && node !== void 0 && settingsPath.length === 0) {
					const sectionError = schema.validate(node, next);
					if (sectionError !== void 0) return sectionError;
				}
				const materializesNativeProfile = layout === "pi-ai" && fallback === void 0 && committedOriginal === void 0 && Object.keys(next).length === 0;
				const ops = props.credentialOnly === true ? [] : materializesNativeProfile ? [{
					op: "set",
					path: [...settingsPath],
					value: {}
				}] : pathOps(settingsPath, committedOriginal, next).filter((op) => op.path.at(-1) !== "apiKeyEnv");
				const submittedVersion = keyDraftVersion.current;
				await save.start({
					ns,
					settingsPath: [...settingsPath],
					ops,
					expectedRevision,
					rotateCredential: keyValue.length > 0
				}, next, keyValue, () => {
					if (keyDraftVersion.current === submittedVersion) changeKeyDraft("");
				});
			};
			const apply = async () => {
				if (disabled) return;
				setFailure(void 0);
				const failure = await applyOnce();
				if (failure !== void 0) setFailure(failure);
			};
			if (node === void 0) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
				className: ModelsSection_module_css_default["error"],
				children: [
					props.provider,
					": ",
					props.t("settingsPathUnresolvable")
				]
			});
			/**
			* The catalog beneath the user layer: what the composition entry pinned, or
			* else the schema default that `resolve` would supply. The effective value
			* cannot answer this — it still carries the stored override until the unset
			* is applied, so reading it would echo that override straight back the
			* moment reset drops it, leaving the rows unchanged until a reload.
			*/
			const inheritedModels = () => {
				return schema.getPath(namespace.base, [...settingsPath, "models"]) ?? schema.nodeAtPath(root, [...settingsPath, "models"])?.meta.default;
			};
			/**
			* The curated fields of one known adapter family. The family arrives
			* narrowed so the per-family branches below are total: an unknown namespace
			* renders the hint instead and never reaches this body.
			*/
			const curatedFields = (family) => {
				const ownsIdentity = family === "pi-ai" && props.declared === true;
				const customModels = schema.getPath(draft, ["models"]);
				const modelsOverridden = schema.hasPath(draft, ["models"]);
				const models = modelDrafts(modelsOverridden ? customModels : inheritedModels());
				const defaultContextWindow = schema.getPath(fallback, ["defaultContextWindow"]);
				const defaultMaxTokens = schema.getPath(fallback, ["maxTokens"]);
				const defaultInput = schema.getPath(fallback, ["defaultInput"]);
				const keyPlaceholder = keyState?.configured === true && props.credentialRequired !== true ? t("keyStored") : family === "pi-ai" ? t("keyPlaceholderNative") : t("keyPlaceholder");
				/** What both family editors take: the rows, whose layer owns them, and the two writes. */
				const catalogProps = {
					models,
					overridden: modelsOverridden,
					t,
					disabled,
					onChange: (next) => {
						setDraft((current) => schema.setPath(current, ["models"], next));
					},
					onReset: () => {
						setDraft((current) => schema.deletePath(current, ["models"]));
					}
				};
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: ModelsSection_module_css_default["field"],
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["fieldLabel"],
							children: t("keyInput")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							className: ModelsSection_module_css_default["input"],
							type: "password",
							autoComplete: "new-password",
							value: keyDraft,
							placeholder: keyPlaceholder,
							"aria-label": t("keyInput"),
							"aria-invalid": shownKeyFailure !== void 0,
							required: props.credentialRequired === true,
							autoFocus: props.autoFocusCredential === true,
							disabled,
							onChange: (event) => {
								changeKeyDraft(event.target.value);
							}
						}),
						shownKeyFailure === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: ModelsSection_module_css_default["error"],
							children: t(shownKeyFailure)
						})
					]
				}), props.credentialOnly === true ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
					className: ModelsSection_module_css_default["customized"],
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", {
						className: ModelsSection_module_css_default["customizedSummary"],
						children: t("customized")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["customizedBody"],
						children: [
							ownsIdentity ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ModelsSection_module_css_default["field"],
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ModelsSection_module_css_default["fieldLabel"],
									children: t("customDisplayName")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									className: ModelsSection_module_css_default["input"],
									type: "text",
									value: stringAt(draft, "displayName") ?? "",
									placeholder: stringAt(schema.getPath(namespace.base, settingsPath), "displayName") ?? props.provider,
									"aria-label": t("customDisplayName"),
									disabled,
									onChange: (event) => {
										setField("displayName", event.target.value);
									}
								})]
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ModelsSection_module_css_default["field"],
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: ModelsSection_module_css_default["fieldLabel"],
										children: t("baseUrl")
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										className: ModelsSection_module_css_default["input"],
										type: "text",
										value: stringAt(draft, "baseURL") ?? "",
										placeholder: family === "deepseek" ? t("deepSeekBaseUrl") : stringAt(fallback, "baseURL") ?? t("baseUrlDefault"),
										"aria-describedby": family === "deepseek" ? `${props.provider}-endpoint-hint` : void 0,
										"aria-label": t("baseUrl"),
										disabled,
										onChange: (event) => {
											setField("baseURL", event.target.value === "" ? void 0 : event.target.value);
										}
									}),
									family === "deepseek" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										id: `${props.provider}-endpoint-hint`,
										className: ModelsSection_module_css_default["advancedHint"],
										children: t("deepSeekEndpointHint")
									}) : null
								]
							}),
							ownsIdentity ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: ModelsSection_module_css_default["field"],
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: ModelsSection_module_css_default["fieldLabel"],
									children: t("customApi")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
									className: `${ModelsSection_module_css_default["input"]} ${ModelsSection_module_css_default["selectInput"]}`,
									value: probeApi ?? "",
									"aria-label": t("customApi"),
									disabled,
									onChange: (event) => {
										setField("api", event.target.value);
									},
									children: [probeApi === void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: "",
										children: t("customApiUnset")
									}) : null, protocols.map((choice) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
										value: choice,
										children: protocolLabel(t, choice)
									}, choice))]
								})]
							}) : null,
							family === "deepseek" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(DeepSeekModelsEditor, {
								...catalogProps,
								defaultContextWindow: typeof defaultContextWindow === "number" ? defaultContextWindow : void 0,
								defaultMaxTokens: typeof defaultMaxTokens === "number" ? defaultMaxTokens : void 0
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelListEditor, {
								...catalogProps,
								catalogProvider: props.declared === true ? void 0 : props.provider,
								defaultInput: Array.isArray(defaultInput) ? defaultInput : void 0,
								probe,
								probeBlocked: keyFailure,
								operations,
								onBusyChange: setListBusy
							})
						]
					})]
				})] });
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: props.credentialOnly === true ? ModelsSection_module_css_default["addBlock"] : ModelsSection_module_css_default["editor"],
				children: [
					props.hideTitle === true ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: ModelsSection_module_css_default["editorHeader"],
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["editorTitle"],
							children: props.displayName
						}), props.provider !== props.displayName ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: ModelsSection_module_css_default["editorRoute"],
							children: props.provider
						}) : null]
					}),
					layout === "unknown" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: `${t("advancedHint")} (${namespace.ns})`
					}) : curatedFields(layout),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: t("saveNoVerification")
					}),
					save.controls,
					failure !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: failure
					}) : null,
					props.credentialOnly === true || modelFailure === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["advancedHint"],
						children: `${t("model")} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}`
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(EditorFooter, {
						t,
						busy,
						submitDisabled: disabled || layout === "unknown" || props.credentialOnly !== true && modelFailure !== void 0 || shownKeyFailure !== void 0 || props.credentialRequired === true && keyValue.length === 0,
						submitLabelKey: props.submitLabelKey ?? "apply",
						submitBusyLabelKey: props.submitBusyLabelKey ?? "applying",
						...props.cancelLabelKey === void 0 ? {} : { cancelLabelKey: props.cancelLabelKey },
						onCancel: () => {
							changeKeyDraft("");
							save.cancel();
							props.onClose(save.record?.phase === "complete");
						},
						onSubmit: () => {
							apply();
						}
					})
				]
			});
		}
		//#endregion
		//#region src/client/ModelsSection.tsx
		/**
		* Models settings section: the provider rows joined from the configurable
		* directory, settings namespaces, and credential states, with one editor
		* card at a time. Rows retain the account-first order supplied by the store
		* and expose only confirmed API-key state through accessible
		* solid configured or missing dots. A whole-section provider without a
		* configured key renders as its open setup card instead of a row, but only in
		* the first-run posture — no provider on the page can serve requests yet — and
		* only until the user closes that card. The add flow is one card behind one
		* button: a mode switch chooses between adopting a dormant directory provider
		* (the catalog select over the provider editor) and declaring a custom model
		* API (the create form). A panel mounts the first time its mode is shown and
		* stays mounted, hidden, while the card is open and its mode stays offered,
		* so switching modes discards neither draft and an unvisited mode costs
		* nothing; the switch holds still while either panel has a write or an
		* endpoint interrogation in flight, since a switch underneath one would
		* orphan the answer. Each card kind owns its own open state, so closing one
		* never discards a draft in another. Every
		* mutation writes through the wire, while a provider removal first requires
		* confirmation; the page re-renders from pushed invalidations or the
		* post-apply reload.
		*/
		/** Render an editor for either the setup posture or an expanded provider row. */
		function renderProviderEditor({ target, ...props }) {
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ProviderEditor, {
				provider: target.provider,
				...target.configurationMode === void 0 ? {} : { configurationMode: target.configurationMode },
				displayName: target.displayName,
				settingsPath: target.settingsPath,
				...target.declared === true ? { declared: true } : {},
				...props
			});
		}
		/**
		* Remove one user-added provider and its page-managed credential. Credential
		* removal comes first so a second-step failure leaves the provider row visible
		* and the whole operation safely retryable; both unsets are idempotent.
		* The settings removal names the profile rather than rebuilding its whole
		* namespace from a partial view.
		* @param operations - the page's Host operations.
		* @param controller - the page store to refresh.
		* @param target - the provider's settings address and optional managed credential.
		* @returns the failure message, or undefined once the write and reload landed.
		*/
		async function removeProviderProfile(operations, controller, target) {
			if (isManagedProvider(target)) return "MANAGED_PROVIDER_READ_ONLY";
			if (target.credentialRef !== void 0) {
				const credential = await operations.removeCredential(target.credentialRef);
				if (credential !== void 0) return credential;
			}
			const written = await operations.writeSettings(target.settingsNs, [{
				op: "unset",
				path: [...target.settingsPath]
			}], void 0);
			if (written.kind !== "written") return written.message;
			await controller.load();
		}
		/**
		* Whether a whole-section provider still needs its first key: an unconfigured
		* credential opens the setup card instead of showing a row. This is the
		* first-run posture alone — a user who can already reach some provider gets an
		* ordinary row with the missing-key dot, since nothing here is blocking them.
		* @param row - the joined provider row.
		* @param anyUsable - whether any joined row can already serve requests.
		* @returns whether to render the setup card.
		*/
		function needsSetup(row, anyUsable) {
			if (anyUsable || isManagedProvider(row.entry)) return false;
			if (row.entry.settingsPath.length > 0) return false;
			return row.credential?.configured !== true;
		}
		/**
		* The provider-card seat's credential fact: the reference this page would use
		* for the row — the profile's `apiKeyEnv`, or the page's derived
		* `<ROUTE>_API_KEY` while the profile names none — confirmed configured. The
		* derived half is what keeps the seat consistent with the editor on the
		* add-provider draft, whose dormant row names no reference yet.
		*/
		function keyConfiguredOf(row) {
			return row.apiKeyEnv !== void 0 ? row.credential?.configured === true : row.derivedCredential?.configured === true;
		}
		function targetOf(row) {
			const managedRef = deriveKeyRef(row.entry.provider);
			const credentialRef = row.apiKeyEnv === managedRef && row.credential?.configured === true && row.credential.writable ? managedRef : void 0;
			return {
				provider: row.entry.provider,
				...row.entry.configurationMode === void 0 ? {} : { configurationMode: row.entry.configurationMode },
				displayName: row.entry.displayName,
				settingsNs: row.entry.settingsNs,
				settingsPath: row.entry.settingsPath,
				...credentialRef === void 0 ? {} : { credentialRef },
				...row.entry.declared === true ? { declared: true } : {}
			};
		}
		/** Stable visible and accessible identity for one provider target. */
		function providerTargetLabel(target) {
			return target.provider === target.displayName ? target.provider : `${target.displayName} (${target.provider})`;
		}
		/** Replace the one provider placeholder in localized destructive-action copy. */
		function providerCopy(template, target) {
			return template.replace("{provider}", () => providerTargetLabel(target));
		}
		/**
		* Render the Models section content column.
		* @param props - slot-delivered injected dependencies.
		* @returns the section, or null while the shell has not injected yet.
		*/
		function ModelsSection(props) {
			const { controller, useSnapshot, operations, schema, t, renderSlot, openSection } = props;
			if (controller === void 0 || useSnapshot === void 0 || operations === void 0 || schema === void 0 || t === void 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Owned, {
				injected: {
					controller,
					useSnapshot,
					operations,
					schema,
					t
				},
				renderSlot,
				openSection
			});
		}
		function Owned(props) {
			const ownerKey = props.injected.useSnapshot((state) => state.ownerKey);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(Loaded, { ...props }, ownerKey ?? "");
		}
		function Loaded({ injected, renderSlot, openSection }) {
			const { controller, operations, schema, t } = injected;
			const snapshot = injected.useSnapshot((value) => value);
			const held = (0, react.useRef)(snapshot);
			if (snapshot.accessCurrent) held.current = snapshot;
			const suspended = !snapshot.accessCurrent;
			const state = suspended ? {
				...held.current,
				writable: false
			} : snapshot;
			(0, react.useEffect)(() => {
				if (snapshot.status === "idle") controller.load();
			}, [controller, snapshot.status]);
			const managedAccount = state.managedAccount;
			const [editing, setEditing] = (0, react.useState)(void 0);
			const [addOpen, setAddOpen] = (0, react.useState)(false);
			const [addMode, setAddMode] = (0, react.useState)("catalog");
			/** The modes shown since the add card opened; each keeps its panel mounted. */
			const [visited, setVisited] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			/** Whether each add panel has a write or an interrogation in flight. */
			const [catalogBusy, setCatalogBusy] = (0, react.useState)(false);
			const [customBusy, setCustomBusy] = (0, react.useState)(false);
			/** Base of the add card's tab and panel ids. */
			const addId = (0, react.useId)();
			const [deleteTarget, setDeleteTarget] = (0, react.useState)(void 0);
			const [deleting, setDeleting] = (0, react.useState)(false);
			const [deleteFailure, setDeleteFailure] = (0, react.useState)(void 0);
			const [savedTarget, setSavedTarget] = (0, react.useState)(void 0);
			const [dismissedSetup, setDismissedSetup] = (0, react.useState)(() => /* @__PURE__ */ new Set());
			const announceSaved = (target) => {
				controller.load().then(() => {
					setSavedTarget(target);
				});
			};
			/**
			* Close the add card whole. The catalog target is forgotten with it, since
			* `editing` doubles as the row editor's target once the card is closed and a
			* refresh could otherwise open the row of a provider the draft never saved.
			* The busy flags reset here because a panel that closes itself on success
			* unmounts before it can report idle.
			*/
			const closeAdd = () => {
				setEditing(void 0);
				setAddOpen(false);
				setCatalogBusy(false);
				setCustomBusy(false);
			};
			const closeEditor = (changed, target) => {
				closeAdd();
				if (changed) announceSaved(target);
			};
			/**
			* Close a setup card, which owns none of the state above: the row-editor
			* and add cards each own one of those, so clearing them here would discard
			* a draft the user opened beside this card. Dismissal is this card's own —
			* the provider falls back to an ordinary row for the rest of the session,
			* and reopens through Edit.
			*/
			const closeSetup = (changed, target) => {
				setDismissedSetup((previous) => new Set([...previous, target.provider]));
				if (changed) announceSaved(target);
			};
			const closeDelete = () => {
				if (deleting) return;
				setDeleteTarget(void 0);
				setDeleteFailure(void 0);
			};
			const confirmDelete = () => {
				/* v8 ignore next -- the action only renders with a target and is disabled while a deletion is pending */
				if (deleteTarget === void 0 || deleting || isManagedProvider(deleteTarget) || state.rows.some((row) => row.entry.provider === deleteTarget.provider && isManagedProvider(row.entry))) return;
				setDeleting(true);
				setDeleteFailure(void 0);
				removeProviderProfile(operations, controller, deleteTarget).then((failure) => {
					if (failure !== void 0) {
						setDeleteFailure(failure === "MANAGED_PROVIDER_READ_ONLY" ? t("managedDescription") : failure);
						return;
					}
					setDeleteTarget(void 0);
				}).finally(() => {
					setDeleting(false);
				});
			};
			if (state.status === "error" && !suspended) {
				/* v8 ignore next -- an error status always carries text; the fallback satisfies the nullable type */
				const errorText = state.error ?? "";
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: ModelsSection_module_css_default["section"],
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["error"],
						children: errorText ? `${t("loadFailed")}: ${errorText}` : t("loadFailed")
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: ModelsSection_module_css_default["secondaryButton"],
						onClick: () => {
							controller.load();
						},
						children: t("retry")
					})]
				});
			}
			const savedRow = savedTarget === void 0 ? void 0 : state.rows.find((row) => row.entry.provider === savedTarget.provider);
			const savedIdentity = savedRow === void 0 ? savedTarget : {
				provider: savedRow.entry.provider,
				displayName: savedRow.entry.displayName
			};
			const anyUsable = state.rows.some(providerUsable);
			const configured = state.rows.filter((row) => row.configured || isManagedProvider(row.entry));
			const configurable = state.rows.filter((row) => state.namespaces.has(row.entry.settingsNs));
			const addable = state.rows.flatMap((row) => {
				const namespace = state.namespaces.get(row.entry.settingsNs);
				return namespace === void 0 || row.configured ? [] : [{
					row,
					namespace
				}];
			});
			const piAi = state.namespaces.get("llm-pi-ai");
			const protocols = protocolChoices(piAi, schema);
			const catalogOffered = !managedAccount && configurable.length > 0;
			const catalogEnabled = addable.length > 0;
			const customOffered = !managedAccount && piAi !== void 0;
			const customEnabled = protocols.length > 0;
			const bothOffered = catalogOffered && customOffered;
			const mode = bothOffered ? addMode : customOffered ? "custom" : "catalog";
			const mounted = (candidate) => mode === candidate || visited.has(candidate);
			const switchLocked = catalogBusy || customBusy;
			const draft = (() => {
				if (!addOpen || !catalogOffered) return void 0;
				const kept = editing === void 0 ? void 0 : state.namespaces.get(editing.settingsNs);
				if (editing !== void 0 && kept !== void 0) return {
					target: editing,
					namespace: kept
				};
				const first = addable[0];
				return first === void 0 ? void 0 : {
					target: targetOf(first.row),
					namespace: first.namespace
				};
			})();
			const addRow = draft === void 0 ? void 0 : state.rows.find((row) => row.entry.provider === draft.target.provider);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [suspended && snapshot.status === "error" && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				role: "alert",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", { children: snapshot.error ? `${t("loadFailed")}: ${snapshot.error}` : t("loadFailed") }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					onClick: () => {
						controller.load();
					},
					children: t("retry")
				})]
			}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: ModelsSection_module_css_default["section"],
				hidden: suspended,
				style: suspended ? { display: "none" } : void 0,
				"aria-hidden": suspended || void 0,
				...suspended ? { inert: "" } : {},
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
						className: ModelsSection_module_css_default["title"],
						children: t("title")
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["intro"],
						children: t(managedAccount ? "managedIntro" : "intro")
					}),
					!state.writable && state.status === "ready" ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["notice"],
						children: t("readOnly")
					}) : null,
					savedIdentity === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: ModelsSection_module_css_default["savedNotice"],
						role: "status",
						"aria-live": "polite",
						children: providerCopy(t("savedProvider"), savedIdentity)
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						className: ModelsSection_module_css_default["rows"],
						children: configured.map((row) => {
							const target = targetOf(row);
							const namespace = state.namespaces.get(target.settingsNs);
							/* v8 ignore next -- the join marks a row configured only when its namespace resolved */
							if (namespace === void 0) return isManagedProvider(row.entry) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
								className: ModelsSection_module_css_default["rowCard"],
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: row.entry.displayName }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
									role: "status",
									children: t("managedCatalogUnavailable")
								})]
							}, row.entry.provider) : null;
							const error = row.entry.error === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
								role: "alert",
								className: ModelsSection_module_css_default["error"],
								children: row.entry.error
							});
							if (needsSetup(row, anyUsable) && !dismissedSetup.has(row.entry.provider)) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
								className: ModelsSection_module_css_default["setupCard"],
								children: [
									error,
									renderProviderEditor({
										target,
										namespace,
										schema,
										operations,
										t,
										readOnly: !state.writable,
										onClose: (changed) => {
											closeSetup(changed, target);
										}
									}),
									renderSlot("settings.models.provider-card", {
										provider: row.entry,
										configured: row.configured,
										keyConfigured: keyConfiguredOf(row)
									}, { entryKey: row.entry.settingsNs })
								]
							}, row.entry.provider);
							const open = !addOpen && editing?.provider === row.entry.provider;
							const credentialConfigured = row.credential?.configured === true;
							const credentialMissing = !credentialConfigured && row.apiKeyEnv !== void 0 && row.credential?.configured === false;
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
								className: ModelsSection_module_css_default["rowCard"],
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: ModelsSection_module_css_default["rowHead"],
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: ModelsSection_module_css_default["rowIdentity"],
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: ModelsSection_module_css_default["rowName"],
													children: row.entry.displayName
												}),
												row.entry.declared === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: ModelsSection_module_css_default["rowTag"],
													children: t("customTag")
												}) : null,
												credentialConfigured ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: `${ModelsSection_module_css_default["credentialDot"]} ${ModelsSection_module_css_default["credentialDotConfigured"]}`,
													role: "img",
													"aria-label": t("credentialConfigured"),
													title: t("credentialConfigured")
												}) : credentialMissing ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: `${ModelsSection_module_css_default["credentialDot"]} ${ModelsSection_module_css_default["credentialDotMissing"]}`,
													role: "img",
													"aria-label": t("credentialMissing"),
													title: t("credentialMissing")
												}) : null
											]
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: ModelsSection_module_css_default["rowActions"],
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: ModelsSection_module_css_default["secondaryButton"],
												"aria-label": providerCopy(t(isManagedProvider(row.entry) ? "viewProvider" : "editProvider"), target),
												onClick: () => {
													setSavedTarget(void 0);
													setAddOpen(false);
													setEditing(open ? void 0 : target);
												},
												children: t(isManagedProvider(row.entry) ? "view" : "edit")
											}), row.removable && !isManagedProvider(row.entry) ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: ModelsSection_module_css_default["dangerButton"],
												"aria-label": providerCopy(t("removeProvider"), target),
												disabled: !state.writable,
												onClick: () => {
													setSavedTarget(void 0);
													setDeleteFailure(void 0);
													setDeleteTarget(target);
												},
												children: t("remove")
											}) : null]
										})]
									}),
									error,
									isManagedProvider(row.entry) && row.accountAvailable !== true && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										role: "status",
										className: ModelsSection_module_css_default["notice"],
										children: t("managedCatalogUnavailable")
									}),
									renderSlot("settings.models.provider-card", {
										provider: row.entry,
										configured: row.configured,
										keyConfigured: keyConfiguredOf(row)
									}, { entryKey: row.entry.settingsNs }),
									open ? renderProviderEditor({
										target,
										namespace,
										schema,
										operations,
										t,
										readOnly: !state.writable,
										onClose: (changed) => {
											closeEditor(changed, target);
										}
									}) : null
								]
							}, row.entry.provider);
						})
					}),
					!managedAccount && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: ModelsSection_module_css_default["addBlock"],
						children: addOpen ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: ModelsSection_module_css_default["addCard"],
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: ModelsSection_module_css_default["addModes"],
									children: [bothOffered ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.SegmentedControl, {
										id: addId,
										label: t("addMode"),
										value: mode,
										disabled: switchLocked,
										options: [{
											value: "catalog",
											label: t("addCatalog"),
											disabled: !catalogEnabled,
											...catalogEnabled ? {} : { title: t("addCatalogExhausted") }
										}, {
											value: "custom",
											label: t("addCustom"),
											disabled: !customEnabled,
											...customEnabled ? {} : { title: t("addCustomUnavailable") }
										}],
										onChange: (next) => {
											setAddMode(next);
											setVisited((previous) => new Set([...previous, next]));
										}
									}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: ModelsSection_module_css_default["editorHeader"],
										children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: ModelsSection_module_css_default["editorTitle"],
											children: t(mode === "catalog" ? "addCatalog" : "addCustom")
										})
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
										className: ModelsSection_module_css_default["advancedHint"],
										children: t(mode === "catalog" ? "addCatalogHint" : "addCustomHint")
									})]
								}),
								mounted("catalog") && draft !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									id: `${addId}-catalog-panel`,
									...bothOffered ? {
										role: "tabpanel",
										"aria-labelledby": `${addId}-catalog`
									} : {},
									hidden: mode !== "catalog",
									className: ModelsSection_module_css_default["addPanel"],
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: ModelsSection_module_css_default["field"],
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: ModelsSection_module_css_default["fieldLabel"],
												children: t("provider")
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("select", {
												className: `${ModelsSection_module_css_default["input"]} ${ModelsSection_module_css_default["selectInput"]}`,
												value: draft.target.provider,
												"aria-label": t("provider"),
												disabled: catalogBusy,
												onChange: (event) => {
													const picked = addable.find((candidate) => candidate.row.entry.provider === event.target.value);
													/* v8 ignore next -- the select only lists addable rows */
													if (picked === void 0) return;
													setEditing(targetOf(picked.row));
												},
												children: addable.map(({ row }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
													value: row.entry.provider,
													children: row.entry.displayName
												}, row.entry.provider))
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)(ProviderEditor, {
											provider: draft.target.provider,
											displayName: draft.target.displayName,
											hideTitle: true,
											namespace: draft.namespace,
											schema,
											settingsPath: draft.target.settingsPath,
											operations,
											t,
											readOnly: !state.writable,
											onClose: (changed) => {
												closeEditor(changed, draft.target);
											},
											onBusyChange: setCatalogBusy
										}, draft.target.provider),
										addRow === void 0 ? null : renderSlot("settings.models.provider-card", {
											provider: addRow.entry,
											configured: addRow.configured,
											keyConfigured: keyConfiguredOf(addRow)
										}, { entryKey: addRow.entry.settingsNs })
									]
								}) : null,
								mounted("custom") && piAi !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									id: `${addId}-custom-panel`,
									...bothOffered ? {
										role: "tabpanel",
										"aria-labelledby": `${addId}-custom`
									} : {},
									hidden: mode !== "custom",
									className: ModelsSection_module_css_default["addPanel"],
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CustomProviderCard, {
										taken: state.rows.map((row) => row.entry.provider),
										protocols,
										revision: piAi.revision,
										operations,
										t,
										readOnly: !state.writable,
										onClose: (changed) => {
											closeAdd();
											if (changed) controller.load();
										},
										onBusyChange: setCustomBusy
									})
								}) : null
							]
						}) : catalogOffered || customOffered ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: ModelsSection_module_css_default["addActions"],
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: ModelsSection_module_css_default["addButton"],
								disabled: !state.writable || !catalogEnabled && !customEnabled,
								onClick: () => {
									const first = addable[0];
									const initial = catalogEnabled ? "catalog" : "custom";
									setSavedTarget(void 0);
									setEditing(first === void 0 ? void 0 : targetOf(first.row));
									setAddMode(initial);
									setVisited(new Set([initial]));
									setAddOpen(true);
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPlusOutlineRegular, { size: 14 }), t("add")]
							})
						}) : null
					}),
					renderSlot("settings.models.footer", openSection ? { openSection } : {}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
						open: !suspended && deleteTarget !== void 0,
						onClose: closeDelete,
						title: deleteTarget === void 0 ? "" : providerCopy(t("deleteTitle"), deleteTarget),
						closeLabel: t("close"),
						description: deleteTarget === void 0 ? "" : providerCopy(deleteTarget.credentialRef === void 0 ? t("deleteDescription") : t("deleteDescriptionWithCredential"), deleteTarget),
						className: ModelsSection_module_css_default["deleteDialog"],
						footer: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							"data-modal-autofocus": true,
							disabled: deleting,
							onClick: closeDelete,
							children: t("cancel")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
							variant: "outline",
							className: ModelsSection_module_css_default["deleteConfirm"],
							disabled: deleting,
							onClick: confirmDelete,
							children: deleteTarget === void 0 ? "" : providerCopy(deleting ? t("deleting") : t("deleteConfirm"), deleteTarget)
						})] }),
						children: deleteFailure === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: ModelsSection_module_css_default["error"],
							children: deleteFailure
						})
					})
				]
			})] });
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-models/src/client/OnboardingModal.module.css.mjs
		const css$1 = "._5y99hW_dialog{width:min(600px,100%);max-height:100%;padding:0}._5y99hW_content{box-sizing:border-box;flex-direction:column;min-height:0;padding:28px;display:flex;overflow-y:auto}._5y99hW_title{color:var(--dsw-alias-label-primary);outline:none;margin:0;font-size:20px;font-weight:500;line-height:28px}._5y99hW_body{margin-top:20px}@media (width<=560px){._5y99hW_content{padding:24px}}";
		const tagId$1 = "@deepseek-ai/dsh-client-ui-settings-models/OnboardingModal.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId$1) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-models";
			tag.dataset.pluginCss = tagId$1;
			tag.textContent = css$1;
			document.head.appendChild(tag);
		}
		var OnboardingModal_module_css_default = {
			"body": "_5y99hW_body",
			"content": "_5y99hW_content",
			"dialog": "_5y99hW_dialog",
			"title": "_5y99hW_title"
		};
		//#endregion
		//#region src/client/OnboardingModal.tsx
		/** Shared modal chrome for every step registered by this onboarding plugin. */
		const ignoreImplicitDismiss = () => {};
		/**
		* Render a blocking onboarding dialog and keep the application root inert.
		* @param props.title - accessible and visible dialog title.
		* @param props.suspended - hide the retained draft and release modal focus ownership.
		* @param props.focusTitle - focus the title when the step has no form control.
		* @param props.children - step-owned body and actions.
		* @returns the body-portaled modal.
		*/
		function OnboardingModal({ title, focusTitle = false, suspended = false, children }) {
			const titleRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				if (suspended) return;
				const appRoot = document.getElementById("root");
				if (appRoot === null) return;
				const previous = appRoot.inert;
				appRoot.inert = true;
				return () => {
					appRoot.inert = previous;
				};
			}, [suspended]);
			(0, react.useEffect)(() => {
				if (focusTitle && !suspended) titleRef.current?.focus();
			}, [focusTitle, suspended]);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
				open: !suspended,
				keepMounted: true,
				title,
				onClose: ignoreImplicitDismiss,
				headless: true,
				className: OnboardingModal_module_css_default.dialog,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: OnboardingModal_module_css_default.content,
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
						ref: titleRef,
						className: OnboardingModal_module_css_default.title,
						tabIndex: focusTitle ? -1 : void 0,
						children: title
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: OnboardingModal_module_css_default.body,
						children
					})]
				})
			});
		}
		//#endregion
		//#region \0dsh-css:/Users/andy/Documents/Chats/outputs/MEMBERSHIP-PRODUCT-PLAN-20260922-001/execution/COORD-NEXT-IMPROVEMENTS-20260926-r1/T5-official-electron-desktop-r1/candidate/core/packages/client/ui-settings-models/src/client/DeepSeekOnboardingDialog.module.css.mjs
		const css = ".lj14SG_description{color:var(--dsw-alias-label-secondary);margin:0;font-size:14px;line-height:24px}.lj14SG_editor{margin-top:24px}@media (width<=560px){.lj14SG_editor{margin-top:20px}}";
		const tagId = "@deepseek-ai/dsh-client-ui-settings-models/DeepSeekOnboardingDialog.module.css";
		if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(tagId) + "]") === null) {
			const tag = document.createElement("style");
			tag.dataset.plugin = "@deepseek-ai/dsh-client-ui-settings-models";
			tag.dataset.pluginCss = tagId;
			tag.textContent = css;
			document.head.appendChild(tag);
		}
		var DeepSeekOnboardingDialog_module_css_default = {
			"description": "lj14SG_description",
			"editor": "lj14SG_editor"
		};
		//#endregion
		//#region src/client/DeepSeekOnboardingDialog.tsx
		/**
		* Official-DeepSeek first-run step. Readiness comes from the same
		* provider/settings/credential join as the Models page: any provider the user
		* can already talk to ends the step, and only a user with none is offered the
		* official DeepSeek route. The step reuses that page's credential editor in
		* the onboarding plugin's shared modal, so the key is entered once.
		*/
		/* v8 ignore next 3 -- closed-union defaults only defend future source widening */
		function assertNever(_value) {
			throw new Error("unexpected DeepSeek onboarding state");
		}
		/**
		* Prompt a first-run user for the official DeepSeek credential while no
		* provider can serve requests and that credential is writable.
		* @param props - settings-shell owner state and Models feature dependencies.
		* @returns the onboarding modal or null when onboarding needs no intervention.
		*/
		function DeepSeekOnboardingDialog(props) {
			const ownerKey = props.useModels((state) => state.ownerKey);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(OwnedOnboarding, { ...props }, ownerKey ?? "");
		}
		function OwnedOnboarding(props) {
			const { complete, controller, useModels, operations, schema, t, renderSlot, automatic, explicit = false } = props;
			const [apiKey, setApiKey] = (0, react.useState)(explicit);
			const snapshot = useModels((value) => value);
			const held = (0, react.useRef)(snapshot);
			if (snapshot.accessCurrent) held.current = snapshot;
			const suspended = !snapshot.accessCurrent && held.current.accessCurrent;
			const state = suspended ? held.current : snapshot;
			const readiness = onboardingReadiness(state);
			(0, react.useEffect)(() => {
				if ((automatic || explicit) && state.status === "idle") controller.load();
			}, [
				controller,
				state.status,
				automatic,
				explicit
			]);
			(0, react.useEffect)(() => {
				if (suspended) return;
				if (!automatic && !explicit || readiness.kind === "adapter-absent" || !explicit && readiness.kind === "provider-ready" || readiness.kind === "unavailable") complete();
			}, [
				complete,
				readiness.kind,
				explicit,
				automatic,
				suspended
			]);
			if (!automatic && !explicit) return null;
			switch (readiness.kind) {
				case "loading":
				case "adapter-absent":
				case "unavailable": return null;
				case "provider-ready":
					if (!explicit) return null;
					break;
				case "credential-missing": break;
				/* v8 ignore next -- every current readiness variant is handled above */
				default: return assertNever(readiness);
			}
			const row = state.rows.find((candidate) => candidate.entry.provider === "deepseek-official" && candidate.entry.settingsNs === "llm-deepseek" && candidate.entry.settingsPath.length === 0);
			const namespace = state.namespaces.get("llm-deepseek");
			/* v8 ignore next 2 -- credential-missing is derived only from this exact joined row. */
			if (row === void 0 || namespace === void 0) return null;
			const finishCredential = (changed) => {
				if (!changed) {
					complete();
					return;
				}
				controller.load();
			};
			const editor = /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(OnboardingModal, {
				title: t("onboardingTitle"),
				suspended,
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
					className: DeepSeekOnboardingDialog_module_css_default.description,
					children: t("onboardingDescription")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: DeepSeekOnboardingDialog_module_css_default.editor,
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ProviderEditor, {
						provider: row.entry.provider,
						displayName: row.entry.displayName,
						namespace,
						schema,
						settingsPath: row.entry.settingsPath,
						operations,
						t,
						readOnly: suspended,
						hideTitle: true,
						credentialOnly: true,
						credentialRequired: true,
						autoFocusCredential: true,
						cancelLabelKey: "onboardingLater",
						submitLabelKey: "onboardingSave",
						submitBusyLabelKey: "onboardingSaving",
						onClose: finishCredential
					})
				})]
			});
			return apiKey ? editor : renderSlot("settings.models.sign-in", {
				complete,
				useApiKey: () => {
					setApiKey(true);
				}
			}, { fallback: editor });
		}
		//#endregion
		//#region src/client/provider-save.ts
		const fail = (code) => {
			throw new Error(code);
		};
		const forbidden = /^(apiKeyEnv|apiKey|key|keyDraft|token|secret|password|authorization|headers|env|__proto__|prototype|constructor)$/i;
		function safe(value, depth = 0) {
			if (depth > 24) fail("saveUnavailable");
			if (value === null || ["string", "boolean"].includes(typeof value) || typeof value === "number" && Number.isFinite(value)) return;
			if (Array.isArray(value)) {
				value.forEach((v) => safe(v, depth + 1));
				return;
			}
			if (!value || typeof value !== "object") return fail("saveUnavailable");
			for (const [key, child] of Object.entries(value)) {
				if (forbidden.test(key)) fail("saveUnavailable");
				safe(child, depth + 1);
			}
		}
		const tuple = (p) => JSON.stringify([
			p.operationId,
			p.ns,
			p.settingsPath,
			p.expectedRevision,
			p.credentialRef,
			p.requiresWrite
		]);
		const sameRequest = (a, b) => JSON.stringify(a) === JSON.stringify(b);
		function createProviderSave(ctx) {
			const source = () => ctx.uiWorkspace?.directoryAccess;
			const access = () => source()?.getSnapshot();
			const subscribe = (listener) => source()?.subscribe?.(listener) ?? (() => {});
			const capture = () => {
				const now = access();
				if (!now?.allowed || !now.ownerKey || !now.generation) return fail("saveMemberChanged");
				return {
					ownerKey: now.ownerKey,
					generation: now.generation
				};
			};
			const check = (who) => {
				const now = capture();
				if (now.ownerKey !== who.ownerKey || now.generation !== who.generation) fail("saveMemberChanged");
			};
			const storageKey = (who) => "baishang.model-provider-save.v1:" + encodeURIComponent(who.ownerKey);
			const validateView = (value, request) => {
				if (!value || value.operationId !== request.operationId || value.ns !== request.ns || JSON.stringify(value.settingsPath) !== JSON.stringify(request.settingsPath) || value.expectedRevision !== request.expectedRevision || value.requiresWrite !== request.rotateCredential || value.verification !== "not-run" || ![
					"prepared",
					"activation-unknown",
					"active"
				].includes(value.status) || value.parameters !== (value.status === "active" ? "saved" : value.status === "prepared" ? "pending" : "unknown") || ![
					"not-requested",
					"unconfirmed",
					"confirmed"
				].includes(value.credential) || (value.requiresWrite ? value.credential === "not-requested" || value.status === "active" && value.credential !== "confirmed" : value.credential !== "not-requested") || (value.requiresWrite ? !/^BAISHANG_MODEL_[0-9A-F]{32}_API_KEY$/.test(value.credentialRef ?? "") : value.credentialRef !== null && typeof value.credentialRef !== "string")) fail("saveUnknown");
			};
			const read = (who) => {
				check(who);
				try {
					const raw = localStorage.getItem(storageKey(who));
					if (!raw) return null;
					if (raw.length > 131072) fail("saveUnavailable");
					const row = JSON.parse(raw);
					if (row.version !== 1 || typeof row.editor !== "string" || row.editor.length > 256 || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(row.request.operationId) || ![
						"prepareRejected",
						"rejectedClosed",
						"prepareUnknown",
						"prepared",
						"writeUnknown",
						"credentialSaved",
						"activateUnknown",
						"complete"
					].includes(row.phase) || !Number.isSafeInteger(row.request.expectedRevision) || !Array.isArray(row.request.settingsPath) || !Array.isArray(row.request.ops) || typeof row.request.rotateCredential !== "boolean") fail("saveUnavailable");
					safe(row.draft);
					safe(row.request.ops);
					if (["prepareRejected", "rejectedClosed"].includes(row.phase) && row.pending !== null) fail("saveUnavailable");
					if (row.pending) validateView(row.pending, row.request);
					else if (![
						"prepareUnknown",
						"prepareRejected",
						"rejectedClosed"
					].includes(row.phase)) fail("saveUnavailable");
					return row;
				} catch {
					return fail("saveUnavailable");
				}
			};
			const write = (who, row) => {
				check(who);
				safe(row.draft);
				safe(row.request.ops);
				const copy = structuredClone(row), raw = JSON.stringify(copy);
				if (raw.length > 131072) fail("saveUnavailable");
				try {
					localStorage.setItem(storageKey(who), raw);
					if (localStorage.getItem(storageKey(who)) !== raw) fail("saveUnavailable");
				} catch {
					return fail("saveUnavailable");
				}
				check(who);
				return copy;
			};
			const locked = async (who, run) => {
				if (!navigator.locks?.request) return fail("saveUnavailable");
				const controller = new AbortController();
				const guard = () => {
					if (controller.signal.aborted) fail("saveMemberChanged");
					check(who);
				};
				const stop = subscribe(() => {
					try {
						check(who);
					} catch {
						controller.abort();
					}
				});
				let rejectAborted = () => {};
				const aborted = new Promise((_resolve, reject) => {
					rejectAborted = () => reject(Error("saveMemberChanged"));
					controller.signal.addEventListener("abort", rejectAborted, { once: true });
				});
				aborted.catch(() => {});
				try {
					guard();
					return await navigator.locks.request(storageKey(who), { signal: controller.signal }, () => {
						guard();
						return Promise.race([run(guard), aborted]);
					});
				} catch (error) {
					if (controller.signal.aborted) return fail("saveMemberChanged");
					throw error;
				} finally {
					stop();
					controller.signal.removeEventListener("abort", rejectAborted);
				}
			};
			const original = (who, expected) => {
				const row = read(who);
				if (!row || row.editor !== expected.editor || !sameRequest(row.request, expected.request) || expected.pending && (!row.pending || tuple(row.pending) !== tuple(expected.pending))) return fail("saveConflict");
				return row;
			};
			const receive = async (who, promise, guard, preparedRequest) => {
				let result;
				try {
					result = await promise;
				} catch {
					guard();
					return fail("saveUnknown");
				}
				guard();
				if (!result.ok) {
					const message = result.error.message;
					if (preparedRequest && result.error.code === "settings/conflict" && message === "SETTINGS_CONFLICT") {
						const row = original(who, preparedRequest);
						if (row.phase !== "prepareUnknown" || row.pending !== null) return fail("saveConflict");
						write(who, {
							...row,
							phase: "prepareRejected"
						});
					}
					if (message === "SECURE_STORAGE_UNAVAILABLE") return fail("saveSecureUnavailable");
					if (/CONFLICT|NOT_OWNED|PENDING_USE_ORIGINAL/.test(message) || result.error.code === "settings/conflict") return fail("saveConflict");
					return fail("saveUnknown");
				}
				return result.value;
			};
			const confirm = async (row, guard) => {
				guard();
				const ref = row.pending?.credentialRef;
				if (!ref || typeof ctx.remote.credentials.queryWrite !== "function") return fail("saveSecureUnavailable");
				let result;
				try {
					result = await ctx.remote.credentials.queryWrite(ref, row.request.operationId);
				} catch {
					guard();
					return fail("saveUnknown");
				}
				guard();
				if (!result.ok) return fail(result.error.message === "SECURE_STORAGE_UNAVAILABLE" ? "saveSecureUnavailable" : "saveUnknown");
				if (result.value.ref !== ref || result.value.operationId !== row.request.operationId) return fail("saveUnknown");
				return result.value.status === "confirmed";
			};
			const activate = async (who, row, guard) => {
				guard();
				row = write(who, {
					...row,
					phase: "activateUnknown"
				});
				const pending = await receive(who, ctx.remote.settings.activateProviderSave(row.request.operationId), guard);
				validateView(pending, row.request);
				if (!row.pending || tuple(pending) !== tuple(row.pending)) return fail("saveConflict");
				return write(who, {
					...row,
					pending,
					phase: pending.status === "active" ? "complete" : "activateUnknown"
				});
			};
			return {
				capture,
				check,
				read,
				access,
				subscribe,
				refresh: (who, ns) => locked(who, async (guard) => {
					guard();
					let result;
					try {
						result = await ctx.remote.settings.describe();
					} catch {
						guard();
						return fail("saveUnavailable");
					}
					guard();
					if (!result.ok || !result.value.writable) return fail("saveUnavailable");
					const namespace = result.value.namespaces.find((view) => view.ns === ns);
					if (!namespace || !Number.isSafeInteger(namespace.revision)) return fail("saveUnavailable");
					return {
						namespace,
						record: read(who)
					};
				}),
				start: (who, editor, request, draft, key, onOperation, onConfirmed) => locked(who, async (guard) => {
					const previous = read(who);
					if (previous && !["complete", "rejectedClosed"].includes(previous.phase)) return fail("saveConflict");
					safe(draft);
					safe(request.ops);
					if (request.rotateCredential !== Boolean(key)) return fail("saveConflict");
					if (typeof ctx.remote.settings.prepareProviderSave !== "function" || typeof ctx.remote.settings.readProviderSave !== "function" || typeof ctx.remote.settings.activateProviderSave !== "function") return fail("saveUnavailable");
					let row = write(who, {
						version: 1,
						editor,
						request: {
							...request,
							operationId: crypto.randomUUID()
						},
						draft,
						phase: "prepareUnknown",
						pending: null
					});
					onOperation(row);
					guard();
					const pending = await receive(who, ctx.remote.settings.prepareProviderSave(row.request), guard, row);
					validateView(pending, row.request);
					if (pending.status !== "prepared") return fail("saveUnknown");
					row = write(who, {
						...row,
						pending,
						phase: "prepared"
					});
					if (pending.requiresWrite) {
						if (typeof ctx.remote.credentials.queryWrite !== "function") return fail("saveSecureUnavailable");
						row = write(who, {
							...row,
							phase: "writeUnknown"
						});
						let result;
						try {
							result = await ctx.remote.credentials.set(pending.credentialRef, key, row.request.operationId);
						} catch {
							guard();
							return fail("saveUnknown");
						}
						guard();
						if (!result.ok) return fail(result.error.message === "SECURE_STORAGE_UNAVAILABLE" ? "saveSecureUnavailable" : "saveUnknown");
						if (!await confirm(row, guard)) return fail("saveUnknown");
						onConfirmed?.(row);
						guard();
					}
					row = write(who, {
						...row,
						phase: "credentialSaved"
					});
					return activate(who, row, guard);
				}),
				recoverRejected: (who, expected) => locked(who, async (guard) => {
					const row = original(who, expected);
					if (row.phase !== "prepareRejected" || row.pending !== null) return fail("saveConflict");
					check(who);
					let result;
					try {
						result = await ctx.remote.settings.describe();
					} catch {
						guard();
						return fail("saveUnavailable");
					}
					guard();
					if (!result.ok || !result.value.writable) return fail("saveUnavailable");
					const namespace = result.value.namespaces.find((view) => view.ns === row.request.ns);
					if (!namespace || !Number.isSafeInteger(namespace.revision)) return fail("saveUnavailable");
					const current = original(who, row);
					if (current.phase !== "prepareRejected" || current.pending !== null) return fail("saveConflict");
					return {
						record: write(who, {
							...current,
							phase: "rejectedClosed"
						}),
						namespace
					};
				}),
				query: (who, expected, onConfirmed) => locked(who, async (guard) => {
					let row = original(who, expected);
					const pending = await receive(who, ctx.remote.settings.readProviderSave(row.request.operationId), guard);
					validateView(pending, row.request);
					if (row.pending && tuple(pending) !== tuple(row.pending)) return fail("saveConflict");
					row = {
						...row,
						pending,
						phase: pending.status === "active" ? "complete" : pending.status === "activation-unknown" ? "activateUnknown" : row.phase
					};
					const confirmed = pending.requiresWrite && await confirm(row, guard);
					if (confirmed) {
						onConfirmed?.(row);
						guard();
					}
					if (row.phase !== "complete" && row.phase !== "activateUnknown" && (!pending.requiresWrite || confirmed)) row = {
						...row,
						phase: "credentialSaved"
					};
					return write(who, row);
				}),
				activate: (who, expected) => locked(who, async (guard) => {
					const row = original(who, expected);
					if (row.phase !== "credentialSaved") return fail("saveUnknown");
					return activate(who, row, guard);
				})
			};
		}
		//#endregion
		//#region src/client/operations.ts
		/**
		* The Host reads and writes the Models cards perform, as callbacks built in the
		* plugin body. Cards receive these instead of a context: the outcomes name what
		* a card renders — a stored view, a stale revision, a refusal message — so the
		* failure codes and Remote namespaces stay in the apply world.
		*/
		/**
		* Bind the page's Host operations to the plugin's own Remote namespaces.
		* @param ctx - the page plugin's context, which declares `remote.credentials`,
		* `remote.llm`, and `remote.settings` in its own `inject`.
		* @returns the callbacks the section and its cards are injected with.
		*/
		function createModelsOperations(ctx) {
			return {
				providerSave: createProviderSave(ctx),
				describeCredential: async (ref) => {
					const response = await ctx.remote.credentials.describe([ref]);
					return response.ok ? response.value[ref] : void 0;
				},
				storeCredential: async (_ref, _value) => "CREDENTIAL_SAVE_NOT_CONNECTED",
				removeCredential: async (ref) => {
					const response = await ctx.remote.credentials.unset(ref);
					return response.ok ? void 0 : response.error.message;
				},
				writeSettings: async (ns, ops, expectedRevision) => {
					const response = await ctx.remote.settings.mutate(ns, ops, expectedRevision);
					if (response.ok) return {
						kind: "written",
						view: response.value
					};
					const { code, message } = response.error;
					return code === "settings/conflict" ? {
						kind: "conflict",
						message
					} : {
						kind: "refused",
						message
					};
				},
				discoverModels: async (settingsNs, request) => {
					const response = await ctx.remote.llm.discoverModels(settingsNs, request);
					return response.ok ? {
						kind: "found",
						models: response.value
					} : {
						kind: "refused",
						message: response.error.message
					};
				}
			};
		}
		//#endregion
		//#region src/client/schema-operations.ts
		/**
		* Hide the Cordis service identity behind bound schema callbacks.
		* @param service - settings-owned schema service available in the apply context.
		* @returns callbacks that cannot expose the service context to React components.
		*/
		function createSettingsSchemaOperations(service) {
			return {
				rehydrate: (serialized) => service.rehydrate(serialized),
				validate: (schema, draft) => service.validate(schema, draft),
				nodeAtPath: (root, path) => service.nodeAtPath(root, path),
				getPath: (value, path) => service.getPath(value, path),
				hasPath: (value, path) => service.hasPath(value, path),
				setPath: (root, path, value) => service.setPath(root, path, value),
				deletePath: (root, path) => service.deletePath(root, path)
			};
		}
		//#endregion
		//#region src/client/locales.ts
		/** Copy dictionaries for the Models settings section. */
		/** English strings (the key-set source of truth for this pair). */
		const en = {
			saveUnavailable: "Reliable save recovery is unavailable. Keep your edits and reopen settings.",
			saveConflict: "The configuration or original operation changed. Keep your edits; close and reopen settings to review the saved operation. No replacement operation was submitted.",
			saveUnknown: "The original save or activation is unconfirmed. Query the original operation; do not resubmit the key.",
			saveSecureUnavailable: "System secure storage is unavailable. Credential saving is unconfirmed; query the original operation.",
			saveMemberChanged: "The account changed. No further steps will run from this editor. Reopen settings for the current account.",
			saveReceiptComplete: "This operation saved parameters and confirmed the credential. This historical receipt does not prove the current active configuration. Model verification was not run.",
			saveParametersComplete: "This operation saved parameters only; no key was written or verified. This historical receipt does not prove the current active configuration. Model verification was not run.",
			saveCredentialConfirmed: "Credential confirmed; configuration activation is unconfirmed. Model verification was not run.",
			saveParametersPrepared: "Parameters prepared; activation is unconfirmed. No key was written or verified.",
			saveQuery: "Query original save",
			savePrepareRejected: "The Host rejected this prepare because the settings changed. No save operation or key write was created. Your non-secret edits are retained.",
			saveRecoverRejected: "End rejected save and refresh",
			saveRejectedClosed: "The rejected operation has ended. Review the refreshed settings and your edits, re-enter a key if needed, then save explicitly.",
			saveActivate: "Activate original configuration",
			saveNoVerification: "Saving does not verify or call the model.",
			secureSaveUnavailable: "Key saving is currently unavailable. Submissions containing a new key will not change parameters. Saving parameters alone does not verify the model.",
			nav: "Models",
			deepSeekAccount: "DeepSeek Account",
			title: "Models",
			intro: "Enter your API keys to use models from the following providers.",
			edit: "Edit",
			view: "View",
			viewProvider: "View {provider}",
			managedCatalogUnavailable: "Managed model catalog is unavailable. Check membership status or retry the directory read.",
			managedIntro: "Conversation models are managed by 汇作AI.",
			managedDescription: "Managed conversation model settings are read-only. Credentials and connection details are managed by 汇作AI.",
			editProvider: "Edit {provider}",
			remove: "Delete",
			removeProvider: "Delete {provider}",
			deleteTitle: "Delete {provider}?",
			deleteDescription: "Deleting {provider} removes its configuration. Any credential it uses is managed elsewhere and will be kept.",
			deleteDescriptionWithCredential: "Deleting {provider} removes its configuration and stored API key.",
			deleteConfirm: "Delete {provider}",
			deleting: "Deleting {provider}…",
			add: "Add model provider",
			addMode: "How to add",
			addCatalog: "Third-party model provider",
			addCustom: "Custom model API",
			addCatalogHint: "Pick OpenAI, Anthropic, Kimi, or another provider from the built-in catalog and enter its API key.",
			addCustomHint: "Connect a relay, a self-hosted server, or any other OpenAI- or Anthropic-compatible endpoint by its base URL, protocol, and models.",
			addCatalogExhausted: "Every catalog provider is already configured.",
			addCustomUnavailable: "No API protocol is available to declare.",
			provider: "Provider",
			close: "Close",
			cancel: "Cancel",
			apply: "Apply",
			applying: "Applying…",
			savedProvider: "Saved {provider}.",
			credentialConfigured: "API key configured",
			credentialMissing: "API key missing",
			readOnly: "The settings document is read-only in this deployment.",
			loadFailed: "Loading the provider directory failed",
			conflict: "Someone else changed these settings while this card was open. Close it and reopen to edit the current values.",
			retry: "Retry",
			keyInput: "API key",
			keyPlaceholder: "Enter your API key",
			keyPlaceholderNative: "Enter a new API key, or leave blank to save parameters only",
			keyStored: "Configured — enter a new value to replace",
			keyEnvLocked: "Provided by the launch environment (read-only)",
			customized: "Customized settings",
			baseUrl: "Base URL",
			baseUrlDefault: "Provider default",
			deepSeekBaseUrl: "https://api.deepseek.com/anthropic",
			deepSeekEndpointHint: "Use an API endpoint compatible with Anthropic Messages.",
			models: "Models",
			modelsInherited: "Using the adapter defaults",
			modelsCustomized: "Customized model catalog",
			resetModels: "Restore defaults",
			model: "Model",
			modelId: "Model ID",
			modelName: "Display name",
			modelNamePlaceholder: "Uses the model ID when empty",
			contextWindow: "Context window",
			contextWindowPlaceholder: "Uses the provider default",
			maxTokens: "Max output tokens",
			maxTokensPlaceholder: "Uses the provider default",
			modelAdvanced: "Model options",
			modelInputTypes: "Input types",
			modelInputText: "Text",
			modelInputImage: "Image",
			addModel: "Add model",
			removeModel: "Delete model",
			modelsEmpty: "No models will be shown in the selector. Unlisted IDs can still be sent directly.",
			keyBlank: "Enter the API key, or leave the field empty to keep the stored one.",
			keyBlankNew: "Enter an API key, or leave the field empty to save parameters only.",
			keyIllegalCharacters: "This API key is not in a valid format. Please check it.",
			modelIdRequired: "Model ID is required.",
			modelIdDuplicate: "Model ID must be unique.",
			modelNameInvalid: "Display name cannot be empty.",
			modelContextInvalid: "Context window must be a positive count, like 131072, 256K, or 1M.",
			modelMaxTokensInvalid: "Max output tokens must be a positive count, like 8192, 64K, or 1M.",
			advancedHint: "Other fields live in cordis.patch.yml; edit that section directly.",
			modelCapacityInvalid: "A capacity must be a number, optionally suffixed K or M.",
			modelDuplicate: "Each model ID may appear once.",
			fetchModels: "Fetch available models",
			fetching: "Asking the provider…",
			fetchNeedsBaseUrl: "Enter the base URL first, then fetch.",
			fetchEmpty: "The provider listed no models. Add them by hand.",
			fetchTitle: "Choose models to add",
			fetchDescription: "These are the models this provider has available. Choose the ones to add.",
			fetchSearch: "Search models",
			fetchNoMatches: "No matching models.",
			fetchSelectAll: "Select all",
			fetchDeselectAll: "Deselect all",
			fetchAdopt: "Add selected",
			customTag: "Custom",
			customRoute: "Provider ID",
			customRouteHint: "Lowercase identifier, starting with a letter, that uniquely names this provider in requests and as its credential name.",
			customRouteInvalid: "Start with a lowercase letter; then lowercase letters, digits, and dashes.",
			customRouteTaken: "A provider already uses this ID.",
			customDisplayName: "Display name",
			customApi: "API protocol",
			customApiUnset: "Not selected",
			protocolOpenAiCompletions: "OpenAI Chat Completions",
			protocolOpenAiResponses: "OpenAI Responses",
			protocolAnthropicMessages: "Anthropic Messages",
			customNeedsBaseUrl: "A custom provider needs a base URL.",
			customBaseUrlInvalid: "Enter a valid HTTP or HTTPS URL.",
			customNeedsModels: "A custom provider needs at least one model.",
			customBaseUrlPlaceholder: "https://gateway.example/v1",
			customAnthropicBaseUrlPlaceholder: "https://gateway.example",
			settingsPathUnresolvable: "unresolvable settings path",
			create: "Create provider",
			creating: "Creating…",
			welcomeTitle: "Internal Testing Notice",
			welcomeBody: "DeepSeek Harness 0.1 remains in testing for Harness developers. Many areas need further improvement, and we welcome feedback from the developer community. DeepSeek Harness's core plugins and foundational APIs will continue to evolve rapidly over the coming months.\n\nWe look forward to exploring the limits of intelligence with developers around the world, building on open-source, open, reusable, and composable infrastructure. We welcome Harness developers everywhere to join the DSH plugin ecosystem.",
			welcomeContinue: "Continue",
			welcomeError: "The acknowledgement could not be saved. Please try again.",
			onboardingTitle: "Add an API key to get started",
			onboardingDescription: "Configure the official DeepSeek provider to start building.",
			onboardingLater: "Configure later",
			onboardingSave: "Save and continue",
			onboardingSaving: "Saving…",
			keyRequired: "Enter an API key to continue."
		};
		/** Chinese strings (same keys as {@link en}). */
		const zh = {
			saveUnavailable: "无法可靠恢复保存操作。请保留编辑并重新打开设置。",
			saveConflict: "配置或原保存操作已变化。请保留编辑，关闭并重新打开设置核对原操作；未提交替代操作。",
			saveUnknown: "原保存或激活结果未确认。请查询原操作，勿重复提交密钥。",
			saveSecureUnavailable: "系统安全存储不可用，密钥保存未确认。请查询原操作。",
			saveMemberChanged: "账号已变化，本编辑器不会继续后续步骤。请重新打开当前账号的设置。",
			saveReceiptComplete: "本操作已保存参数并确认凭据；此历史回执不代表当前生效配置。未执行模型验证。",
			saveParametersComplete: "本操作仅保存参数，未写入或验证密钥；此历史回执不代表当前生效配置。未执行模型验证。",
			saveCredentialConfirmed: "凭据已确认，配置激活尚未确认；未执行模型验证。",
			saveParametersPrepared: "参数已准备，激活尚未确认；未写入或验证密钥。",
			saveQuery: "查询原保存操作",
			savePrepareRejected: "设置已变化，Host 明确拒绝了本次准备，未创建保存操作或写入密钥。非秘密编辑已保留。",
			saveRecoverRejected: "结束已拒绝操作并刷新",
			saveRejectedClosed: "已结束被拒绝的操作。请核对最新设置与编辑，需要时重新输入密钥，再主动保存。",
			saveActivate: "激活原配置",
			saveNoVerification: "保存不会验证或调用模型。",
			secureSaveUnavailable: "密钥保存暂不可用。含新密钥的提交不会修改配置参数；单独保存参数不代表模型已验证。",
			nav: "模型",
			deepSeekAccount: "DeepSeek 账号",
			title: "模型",
			intro: "填入各提供商的 API 密钥即可使用其模型。",
			edit: "编辑",
			view: "查看",
			viewProvider: "查看 {provider}",
			managedCatalogUnavailable: "托管模型目录暂不可用，请核对会员状态或重新读取目录。",
			managedIntro: "对话模型由汇作AI统一提供。",
			managedDescription: "此对话模型由汇作AI托管，仅供查看。凭据与连接信息由汇作AI统一管理。",
			editProvider: "编辑 {provider}",
			remove: "删除",
			removeProvider: "删除 {provider}",
			deleteTitle: "删除 {provider}？",
			deleteDescription: "删除 {provider} 会移除其配置；其使用的凭证（如有）由其他位置管理，将会保留。",
			deleteDescriptionWithCredential: "删除 {provider} 会移除其配置和存储的 API 密钥。",
			deleteConfirm: "删除 {provider}",
			deleting: "正在删除 {provider}…",
			add: "添加模型提供商",
			addMode: "添加方式",
			addCatalog: "第三方模型提供商",
			addCustom: "自定义模型 API",
			addCatalogHint: "从内置目录中选择 OpenAI、Anthropic、Kimi 等提供商，填入其 API 密钥即可使用。",
			addCustomHint: "连接中转站、自部署服务或其他兼容 OpenAI / Anthropic 协议的接口，需填写 API 地址、协议和模型。",
			addCatalogExhausted: "目录中的提供商都已添加。",
			addCustomUnavailable: "没有可用的 API 协议。",
			provider: "提供商",
			close: "关闭",
			cancel: "取消",
			apply: "保存",
			applying: "保存中…",
			savedProvider: "已保存 {provider}。",
			credentialConfigured: "API 密钥已配置",
			credentialMissing: "API 密钥缺失",
			readOnly: "当前部署的设置文档为只读。",
			loadFailed: "加载提供商目录失败",
			conflict: "这张卡片打开期间，这些设置已被其他地方改动。请关闭后重新打开，在当前值上编辑。",
			retry: "重试",
			keyInput: "API 密钥",
			keyPlaceholder: "输入 API 密钥",
			keyPlaceholderNative: "输入新 API 密钥，或留空仅保存参数",
			keyStored: "已配置——输入新值可替换",
			keyEnvLocked: "由启动环境提供（只读）",
			customized: "自定义设置",
			baseUrl: "API 地址",
			baseUrlDefault: "提供商默认",
			deepSeekBaseUrl: "https://api.deepseek.com/anthropic",
			deepSeekEndpointHint: "请填写兼容 Anthropic Messages 协议的 API 地址。",
			models: "模型目录",
			modelsInherited: "正在使用适配器默认模型",
			modelsCustomized: "已自定义模型目录",
			resetModels: "恢复默认模型",
			model: "模型",
			modelId: "模型 ID",
			modelName: "显示名称",
			modelNamePlaceholder: "留空时使用模型 ID",
			contextWindow: "上下文窗口",
			contextWindowPlaceholder: "使用提供商默认值",
			maxTokens: "最大输出 token 数",
			maxTokensPlaceholder: "使用提供商默认值",
			modelAdvanced: "模型选项",
			modelInputTypes: "输入类型",
			modelInputText: "文本",
			modelInputImage: "图片",
			addModel: "添加模型",
			removeModel: "删除模型",
			modelsEmpty: "模型选择器中将不显示任何模型；目录外 ID 仍可直接发送。",
			keyBlank: "请输入 API 密钥；留空则保持已存储的密钥。",
			keyBlankNew: "请输入 API 密钥；留空仅保存参数，不代表模型已就绪。",
			keyIllegalCharacters: "该 API 密钥格式错误，请检查。",
			modelIdRequired: "模型 ID 不能为空。",
			modelIdDuplicate: "模型 ID 不能重复。",
			modelNameInvalid: "显示名称不能为空。",
			modelContextInvalid: "上下文窗口必须是正数，例如 131072、256K 或 1M。",
			modelMaxTokensInvalid: "最大输出 token 数必须是正数，例如 8192、64K 或 1M。",
			advancedHint: "其余字段在 cordis.patch.yml 中，请直接编辑对应段。",
			modelCapacityInvalid: "容量需为数字，可加 K 或 M 后缀。",
			modelDuplicate: "每个模型 ID 只能出现一次。",
			fetchModels: "获取可用模型",
			fetching: "正在询问提供商…",
			fetchNeedsBaseUrl: "请先填写 API 地址，再获取。",
			fetchEmpty: "该提供商没有列出任何模型，请手动添加。",
			fetchTitle: "选择要添加的模型",
			fetchDescription: "以下是模型提供商的可用模型，勾选要添加的模型。",
			fetchSearch: "搜索模型",
			fetchNoMatches: "没有匹配的模型。",
			fetchSelectAll: "全选",
			fetchDeselectAll: "取消全选",
			fetchAdopt: "添加所选",
			customTag: "自定义",
			customRoute: "Provider ID",
			customRouteHint: "以小写字母开头的标识，在请求中唯一标识该提供商，并用于派生凭据名。",
			customRouteInvalid: "需以小写字母开头，之后可用小写字母、数字和短横线。",
			customRouteTaken: "已有提供商使用了这个 ID。",
			customDisplayName: "显示名称",
			customApi: "API 协议",
			customApiUnset: "未选择",
			protocolOpenAiCompletions: "OpenAI Chat Completions",
			protocolOpenAiResponses: "OpenAI Responses",
			protocolAnthropicMessages: "Anthropic Messages",
			customNeedsBaseUrl: "自定义模型 API 需要填写 API 地址。",
			customBaseUrlInvalid: "请输入有效的 HTTP 或 HTTPS 地址。",
			customNeedsModels: "自定义模型 API 至少需要一个模型。",
			customBaseUrlPlaceholder: "https://gateway.example/v1",
			customAnthropicBaseUrlPlaceholder: "https://gateway.example",
			settingsPathUnresolvable: "无法解析设置路径",
			create: "创建提供商",
			creating: "创建中…",
			welcomeTitle: "内测声明",
			welcomeBody: "DeepSeek Harness 目前的 0.1 版本仍处在面向 Harness 开发者进行测试的阶段，还有许多地方需要持续改进和打磨，希望听取广大开发者的反馈建议。预计 DeepSeek Harness 的核心插件以及基础 API 都会在接下来的一段时间内快速迭代、持续演化。\n\n我们期待与全球开发者一起，在开源、开放、可复用、可组合的基础设施之上，共同探索智能上限。欢迎全球 Harness 开发者加入 DSH 插件生态。",
			welcomeContinue: "继续",
			welcomeError: "暂时无法保存确认状态，请重试。",
			onboardingTitle: "添加一个 API Key 开始使用",
			onboardingDescription: "配置 DeepSeek 官方模型，即可开始使用。",
			onboardingLater: "稍后配置",
			onboardingSave: "保存并继续",
			onboardingSaving: "保存中…",
			keyRequired: "请输入 API 密钥后继续。"
		};
		//#endregion
		//#region ../../../vendor/cosmokit/src/misc.ts
		/** Return true when a value is `null` or `undefined`. */
		function isNullable(value) {
			return value === null || value === void 0;
		}
		/** Return true for non-array object values. */
		function isPlainObject(data) {
			return data && typeof data === "object" && !Array.isArray(data);
		}
		/** Filter object entries and return a new object. */
		function filterKeys(object, filter) {
			return Object.fromEntries(Object.entries(object).filter(([key, value]) => filter(key, value)));
		}
		/** Map object values while preserving the original key set. */
		function mapValues(object, transform) {
			return Object.fromEntries(Object.entries(object).map(([key, value]) => [key, transform(value, key)]));
		}
		/** Pick selected keys from an object, optionally including `undefined` values. */
		function pick(source, keys, forced) {
			if (!keys) return { ...source };
			const result = {};
			for (const key of keys) if (forced || source[key] !== void 0) result[key] = source[key];
			return result;
		}
		//#endregion
		//#region ../../../vendor/cosmokit/src/volatile.ts
		/** Shared config references used by schema validators and plugin runtimes. */
		const write = Symbol.for("cosmokit.volatile.write");
		function snapshot(value, ancestors = /* @__PURE__ */ new Set()) {
			if (typeof value === "function") throw new TypeError("volatile config cannot contain functions");
			if (value === null || typeof value !== "object") return value;
			if (ancestors.has(value)) throw new TypeError("volatile config cannot contain cycles");
			ancestors.add(value);
			try {
				if (Array.isArray(value)) return Object.freeze(value.map((item) => snapshot(item, ancestors)));
				if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) throw new TypeError("volatile config objects must be plain objects or arrays");
				return Object.freeze(Object.fromEntries(Object.entries(value).map(([key, item]) => [key, snapshot(item, ancestors)])));
			} finally {
				ancestors.delete(value);
			}
		}
		/**
		* Create a detached reference containing an immutable copy of the supplied data.
		* @param value - validated config data; class instances and functions are unsupported.
		* @returns a reference whose value is updated only by its owning runtime.
		*/
		function createVolatile(value) {
			let current = snapshot(value);
			return Object.freeze({
				get: () => current,
				[write]: (value) => {
					current = value;
				}
			});
		}
		/**
		* Identify references across ESM/CJS copies of the shared library.
		* @param value - a parsed config value.
		* @returns whether the value implements the shared reference protocol.
		*/
		function isVolatile(value) {
			return typeof value === "object" && value !== null && write in value;
		}
		//#endregion
		//#region ../../../vendor/cosmokit/src/types.ts
		/** Test values using `instanceof` with a `toStringTag` fallback. */
		function is(type, value) {
			if (arguments.length === 1) return (value) => is(type, value);
			return type in globalThis && value instanceof globalThis[type] || Object.prototype.toString.call(value).slice(8, -1) === type;
		}
		function isArrayBufferLike(value) {
			return is("ArrayBuffer", value) || is("SharedArrayBuffer", value);
		}
		function isArrayBufferSource(value) {
			return isArrayBufferLike(value) || ArrayBuffer.isView(value);
		}
		let Binary;
		(function(_Binary) {
			_Binary.is = isArrayBufferLike;
			_Binary.isSource = isArrayBufferSource;
			function fromSource(source) {
				if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
				else return source;
			}
			_Binary.fromSource = fromSource;
			function toBase64(source) {
				source = fromSource(source);
				if (typeof Buffer !== "undefined") return Buffer.from(source).toString("base64");
				let binary = "";
				const bytes = new Uint8Array(source);
				for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
				return btoa(binary);
			}
			_Binary.toBase64 = toBase64;
			function fromBase64(source) {
				if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "base64"));
				return Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
			}
			_Binary.fromBase64 = fromBase64;
			function toHex(source) {
				source = fromSource(source);
				if (typeof Buffer !== "undefined") return Buffer.from(source).toString("hex");
				return Array.from(new Uint8Array(source), (byte) => byte.toString(16).padStart(2, "0")).join("");
			}
			_Binary.toHex = toHex;
			function fromHex(source) {
				if (typeof Buffer !== "undefined") return fromSource(Buffer.from(source, "hex"));
				const hex = source.length % 2 === 0 ? source : source.slice(0, source.length - 1);
				const buffer = [];
				for (let i = 0; i < hex.length; i += 2) buffer.push(parseInt(`${hex[i]}${hex[i + 1]}`, 16));
				return Uint8Array.from(buffer).buffer;
			}
			_Binary.fromHex = fromHex;
		})(Binary || (Binary = {}));
		Binary.fromBase64;
		Binary.toBase64;
		Binary.fromHex;
		Binary.toHex;
		/** Deep-clone common JavaScript values while preserving prototypes and cycles. */
		function clone(source, refs = /* @__PURE__ */ new Map()) {
			if (!source || typeof source !== "object") return source;
			if (is("Date", source)) return new Date(source.valueOf());
			if (is("RegExp", source)) return new RegExp(source.source, source.flags);
			if (isArrayBufferLike(source)) return source.slice(0);
			if (ArrayBuffer.isView(source)) return source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength);
			const cached = refs.get(source);
			if (cached) return cached;
			if (Array.isArray(source)) {
				const result = [];
				refs.set(source, result);
				source.forEach((value, index) => {
					result[index] = Reflect.apply(clone, null, [value, refs]);
				});
				return result;
			}
			const result = Object.create(Object.getPrototypeOf(source));
			refs.set(source, result);
			for (const key of Reflect.ownKeys(source)) {
				const descriptor = { ...Reflect.getOwnPropertyDescriptor(source, key) };
				if ("value" in descriptor) descriptor.value = Reflect.apply(clone, null, [descriptor.value, refs]);
				Reflect.defineProperty(result, key, descriptor);
			}
			return result;
		}
		/**
		* Compare values recursively, treating two volatile references as equal regardless of value.
		* Strict comparison distinguishes null/undefined, treats opaque objects by identity,
		* compares URLs by normalized href, treats array holes as undefined, and considers distinct cyclic structures unequal.
		* @param a - first value.
		* @param b - second value.
		* @param strict - whether to require strict data equality outside volatile references.
		* @returns whether the values compare equal.
		*/
		function deepEqual(a, b, strict) {
			const ancestors = /* @__PURE__ */ new Set();
			function compare(a, b) {
				if (a === b) return true;
				if (isVolatile(a) || isVolatile(b)) return isVolatile(a) && isVolatile(b);
				if (!strict && isNullable(a) && isNullable(b)) return true;
				if (typeof a !== typeof b || typeof a !== "object" || !a || !b) return false;
				if (ancestors.has(a)) return false;
				function check(test, then) {
					return test(a) ? test(b) ? then(a, b) : false : test(b) ? false : void 0;
				}
				ancestors.add(a);
				try {
					return check(Array.isArray, (a, b) => {
						if (a.length !== b.length) return false;
						for (let index = 0; index < a.length; index++) if (!compare(a[index], b[index])) return false;
						return true;
					}) ?? check(is("Date"), (a, b) => a.valueOf() === b.valueOf()) ?? check(is("URL"), (a, b) => a.href === b.href) ?? check(is("RegExp"), (a, b) => a.source === b.source && a.flags === b.flags) ?? check(isArrayBufferLike, (a, b) => {
						if (a.byteLength !== b.byteLength) return false;
						const viewA = new Uint8Array(a);
						const viewB = new Uint8Array(b);
						for (let i = 0; i < viewA.length; i++) if (viewA[i] !== viewB[i]) return false;
						return true;
					}) ?? ((!strict || [a, b].every((value) => Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) && Object.keys({
						...a,
						...b
					}).every((key) => compare(a[key], b[key])));
				} finally {
					ancestors.delete(a);
				}
			}
			return compare(a, b);
		}
		//#endregion
		//#region ../../../vendor/cosmokit/src/time.ts
		let Time;
		(function(_Time) {
			_Time.millisecond = 1;
			const second = _Time.second = 1e3;
			const minute = _Time.minute = second * 60;
			const hour = _Time.hour = minute * 60;
			const day = _Time.day = hour * 24;
			const week = _Time.week = day * 7;
			let timezoneOffset = (/* @__PURE__ */ new Date()).getTimezoneOffset();
			function setTimezoneOffset(offset) {
				timezoneOffset = offset;
			}
			_Time.setTimezoneOffset = setTimezoneOffset;
			function getTimezoneOffset() {
				return timezoneOffset;
			}
			_Time.getTimezoneOffset = getTimezoneOffset;
			function getDateNumber(date = /* @__PURE__ */ new Date(), offset) {
				if (typeof date === "number") date = new Date(date);
				if (offset === void 0) offset = timezoneOffset;
				return Math.floor((date.valueOf() / minute - offset) / 1440);
			}
			_Time.getDateNumber = getDateNumber;
			function fromDateNumber(value, offset) {
				const date = new Date(value * day);
				if (offset === void 0) offset = timezoneOffset;
				return new Date(+date + offset * minute);
			}
			_Time.fromDateNumber = fromDateNumber;
			const numeric = /\d+(?:\.\d+)?/.source;
			const timeRegExp = new RegExp(`^${[
				"w(?:eek(?:s)?)?",
				"d(?:ay(?:s)?)?",
				"h(?:our(?:s)?)?",
				"m(?:in(?:ute)?(?:s)?)?",
				"s(?:ec(?:ond)?(?:s)?)?"
			].map((unit) => `(${numeric}${unit})?`).join("")}$`);
			function parseTime(source) {
				const capture = timeRegExp.exec(source);
				if (!capture) return 0;
				return (parseFloat(capture[1]) * week || 0) + (parseFloat(capture[2]) * day || 0) + (parseFloat(capture[3]) * hour || 0) + (parseFloat(capture[4]) * minute || 0) + (parseFloat(capture[5]) * second || 0);
			}
			_Time.parseTime = parseTime;
			function parseDate(date) {
				const parsed = parseTime(date);
				if (parsed) date = Date.now() + parsed;
				else if (/^\d{1,2}(:\d{1,2}){1,2}$/.test(date)) date = `${(/* @__PURE__ */ new Date()).toLocaleDateString()}-${date}`;
				else if (/^\d{1,2}-\d{1,2}-\d{1,2}(:\d{1,2}){1,2}$/.test(date)) date = `${(/* @__PURE__ */ new Date()).getFullYear()}-${date}`;
				return date ? new Date(date) : /* @__PURE__ */ new Date();
			}
			_Time.parseDate = parseDate;
			function format(ms) {
				const abs = Math.abs(ms);
				if (abs >= day - hour / 2) return Math.round(ms / day) + "d";
				else if (abs >= hour - minute / 2) return Math.round(ms / hour) + "h";
				else if (abs >= minute - second / 2) return Math.round(ms / minute) + "m";
				else if (abs >= second) return Math.round(ms / second) + "s";
				return ms + "ms";
			}
			_Time.format = format;
			function toDigits(source, length = 2) {
				return source.toString().padStart(length, "0");
			}
			_Time.toDigits = toDigits;
			function template(template, time = /* @__PURE__ */ new Date()) {
				return template.replace("yyyy", time.getFullYear().toString()).replace("yy", time.getFullYear().toString().slice(2)).replace("MM", toDigits(time.getMonth() + 1)).replace("dd", toDigits(time.getDate())).replace("hh", toDigits(time.getHours())).replace("mm", toDigits(time.getMinutes())).replace("ss", toDigits(time.getSeconds())).replace("SSS", toDigits(time.getMilliseconds(), 3));
			}
			_Time.template = template;
		})(Time || (Time = {}));
		//#endregion
		//#region ../../../vendor/schemastery/src/index.ts
		const kSchema = Symbol.for("schemastery");
		const kValidationError = Symbol.for("ValidationError");
		globalThis.__schemastery_index__ ??= 0;
		globalThis.__schemastery_refs__ = void 0;
		var ValidationError = class extends TypeError {
			options;
			name = "ValidationError";
			constructor(message, options) {
				let prefix = "$";
				for (const segment of options.path || []) if (typeof segment === "string") prefix += "." + segment;
				else if (typeof segment === "number") prefix += "[" + segment + "]";
				else if (typeof segment === "symbol") prefix += `[Symbol(${segment.toString()})]`;
				if (prefix.startsWith(".")) prefix = prefix.slice(1);
				super((prefix === "$" ? "" : `${prefix} `) + message);
				this.options = options;
			}
			static is(error) {
				return !!error?.[kValidationError];
			}
		};
		Object.defineProperty(ValidationError.prototype, kValidationError, { value: true });
		const Schema = function(options) {
			const schema = function(data, options = {}) {
				return Schema.resolve(data, schema, options)[0];
			};
			if (options.refs) {
				const refs = mapValues(options.refs, (options) => new Schema(options));
				const getRef = (uid) => refs[uid];
				for (const key in refs) {
					const options = refs[key];
					options.sKey = getRef(options.sKey);
					options.inner = getRef(options.inner);
					options.list = options.list && options.list.map(getRef);
					options.dict = options.dict && mapValues(options.dict, getRef);
				}
				return refs[options.uid];
			}
			Object.assign(schema, options);
			if (typeof schema.callback === "string") try {
				schema.callback = new Function("return " + schema.callback)();
			} catch {}
			Object.defineProperty(schema, "uid", { value: globalThis.__schemastery_index__++ });
			Object.setPrototypeOf(schema, Schema.prototype);
			schema.meta ||= {};
			schema.toString = schema.toString.bind(schema);
			return schema;
		};
		Schema.prototype = Object.create(Function.prototype);
		Schema.prototype[kSchema] = true;
		Object.defineProperty(Schema.prototype, "~standard", { get() {
			return {
				version: 1,
				vendor: "schemastery",
				validate: (value) => {
					try {
						return { value: Schema.resolve(value, this, {})[0] };
					} catch (error) {
						if (ValidationError.is(error)) return { issues: [{
							message: error.message,
							path: error.options.path
						}] };
						throw error;
					}
				}
			};
		} });
		Schema.ValidationError = ValidationError;
		Schema.prototype.toJSON = function toJSON() {
			if (globalThis.__schemastery_refs__) {
				globalThis.__schemastery_refs__[this.uid] ??= JSON.parse(JSON.stringify({ ...this }));
				return this.uid;
			}
			globalThis.__schemastery_refs__ = { [this.uid]: { ...this } };
			globalThis.__schemastery_refs__[this.uid] = JSON.parse(JSON.stringify({ ...this }));
			const result = {
				uid: this.uid,
				refs: globalThis.__schemastery_refs__
			};
			globalThis.__schemastery_refs__ = void 0;
			return result;
		};
		Schema.prototype.set = function set(key, value) {
			this.dict[key] = value;
			return this;
		};
		Schema.prototype.push = function push(value) {
			this.list.push(value);
			return this;
		};
		function mergeDesc(original, messages) {
			const result = typeof original === "string" ? { "": original } : { ...original };
			for (const locale in messages) {
				const value = messages[locale];
				if (value?.$description || value?.$desc) result[locale] = value.$description || value.$desc;
				else if (typeof value === "string") result[locale] = value;
			}
			return result;
		}
		function getInner(value) {
			return value?.$value ?? value?.$inner;
		}
		function extractKeys(data) {
			return filterKeys(data ?? {}, (key) => !key.startsWith("$"));
		}
		Schema.prototype.i18n = function i18n(messages) {
			const schema = Schema(this);
			const desc = mergeDesc(schema.meta.description, messages);
			if (Object.keys(desc).length) schema.meta.description = desc;
			if (schema.dict) schema.dict = mapValues(schema.dict, (inner, key) => {
				return inner.i18n(mapValues(messages, (data) => getInner(data)?.[key] ?? data?.[key]));
			});
			if (schema.list) schema.list = schema.list.map((inner, index) => {
				return inner.i18n(mapValues(messages, (data = {}) => {
					if (Array.isArray(getInner(data))) return getInner(data)[index];
					if (Array.isArray(data)) return data[index];
					return extractKeys(data);
				}));
			});
			if (schema.inner) schema.inner = schema.inner.i18n(mapValues(messages, (data) => {
				if (getInner(data)) return getInner(data);
				return extractKeys(data);
			}));
			if (schema.sKey) schema.sKey = schema.sKey.i18n(mapValues(messages, (data) => data?.$key));
			return schema;
		};
		Schema.prototype.extra = function extra(key, value) {
			const schema = Schema(this);
			schema.meta = {
				...schema.meta,
				[key]: value
			};
			return schema;
		};
		for (const key of [
			"required",
			"disabled",
			"collapse",
			"hidden",
			"loose"
		]) Object.assign(Schema.prototype, { [key](value = true) {
			const schema = Schema(this);
			schema.meta = {
				...schema.meta,
				[key]: value
			};
			return schema;
		} });
		Schema.prototype.deprecated = function deprecated() {
			const schema = Schema(this);
			schema.meta.badges ||= [];
			schema.meta.badges.push({
				text: "deprecated",
				type: "danger"
			});
			return schema;
		};
		Schema.prototype.experimental = function experimental() {
			const schema = Schema(this);
			schema.meta.badges ||= [];
			schema.meta.badges.push({
				text: "experimental",
				type: "warning"
			});
			return schema;
		};
		Schema.prototype.pattern = function pattern(regexp) {
			const schema = Schema(this);
			const pattern = pick(regexp, ["source", "flags"]);
			schema.meta = {
				...schema.meta,
				pattern
			};
			return schema;
		};
		Schema.prototype.simplify = function simplify(value) {
			if (isVolatile(value)) value = value.get();
			if (deepEqual(value, this.meta.default, this.type === "dict")) return null;
			if (isNullable(value)) return value;
			if (this.type === "object" || this.type === "dict") {
				const result = {};
				for (const key in value) {
					const item = (this.type === "object" ? this.dict[key] : this.inner)?.simplify(value[key]);
					if (this.type === "dict" || !isNullable(item)) result[key] = item;
				}
				if (deepEqual(result, this.meta.default, this.type === "dict")) return null;
				return result;
			} else if (this.type === "array" || this.type === "tuple") {
				const result = [];
				value.forEach((value, index) => {
					const schema = this.type === "array" ? this.inner : this.list[index];
					const item = schema ? schema.simplify(value) : value;
					result.push(item);
				});
				return result;
			} else if (this.type === "intersect") {
				const result = {};
				for (const item of this.list) Object.assign(result, item.simplify(value));
				return result;
			} else if (this.type === "union") for (const schema of this.list) try {
				Schema.resolve(value, schema, {});
				return schema.simplify(value);
			} catch {}
			return value;
		};
		Schema.prototype.toString = function toString(inline) {
			return formatters[this.type]?.(this, inline) ?? `Schema<${this.type}>`;
		};
		Schema.prototype.role = function role(role, extra) {
			const schema = Schema(this);
			schema.meta = {
				...schema.meta,
				role,
				extra
			};
			return schema;
		};
		for (const key of [
			"default",
			"link",
			"comment",
			"description",
			"max",
			"min",
			"step"
		]) Object.assign(Schema.prototype, { [key](value) {
			const schema = Schema(this);
			schema.meta = {
				...schema.meta,
				[key]: value
			};
			return schema;
		} });
		Schema.prototype.volatile = function volatile() {
			if (this.meta.volatile) throw new TypeError("volatile schema is already wrapped");
			return this.extra("volatile", true);
		};
		const resolvers = {};
		const checkedVolatile = Symbol("checked-volatile-schema");
		function validateVolatileSchema(schema, path = [], blocked = false, seen = /* @__PURE__ */ new Map()) {
			const states = seen.get(schema) ?? /* @__PURE__ */ new Set();
			if (states.has(blocked)) return;
			states.add(blocked);
			seen.set(schema, states);
			if (schema.meta?.volatile && blocked) throw new ValidationError("volatile fields require a fixed object path without an enclosing volatile field", { path });
			const nested = blocked || !!schema.meta?.volatile;
			if (schema.dict) for (const [key, child] of Object.entries(schema.dict)) validateVolatileSchema(child, [...path, key], nested, seen);
			if (schema.sKey) validateVolatileSchema(schema.sKey, [...path, "<key>"], true, seen);
			if (schema.inner && (schema.type !== "lazy" || schema.inner[kSchema])) validateVolatileSchema(schema.inner, [...path, "*"], true, seen);
			if (schema.list) for (let index = 0; index < schema.list.length; index++) validateVolatileSchema(schema.list[index], [...path, String(index)], true, seen);
		}
		Schema.extend = function extend(type, resolve) {
			resolvers[type] = resolve;
		};
		Schema.resolve = function resolve(data, schema, options = {}, strict = false) {
			if (!schema) return [data];
			if (!options[checkedVolatile]) {
				validateVolatileSchema(schema, options.path);
				options = {
					...options,
					[checkedVolatile]: true
				};
			}
			if (schema.meta?.volatile) {
				const inner = Schema(schema);
				inner.meta = {
					...schema.meta,
					volatile: false
				};
				const [value, adapted] = Schema.resolve(data, inner, options, strict);
				try {
					return [createVolatile(value), adapted];
				} catch (error) {
					throw new ValidationError(error instanceof Error ? error.message : String(error), options);
				}
			}
			if (options.ignore?.(data, schema)) return [data];
			if (isNullable(data) && schema.type !== "lazy") {
				if (schema.meta.required) throw new ValidationError(`missing required value`, options);
				let current = schema;
				let fallback = schema.meta.default;
				while (current?.type === "intersect" && isNullable(fallback)) {
					current = current.list[0];
					fallback = current?.meta.default;
				}
				if (isNullable(fallback)) return [data];
				data = clone(fallback);
			}
			const callback = resolvers[schema.type];
			if (!callback) throw new ValidationError(`unsupported type "${schema.type}"`, options);
			try {
				return callback(data, schema, options, strict);
			} catch (error) {
				if (!schema.meta.loose) throw error;
				return [schema.meta.default];
			}
		};
		Schema.from = function from(source) {
			if (isNullable(source)) return Schema.any();
			else if ([
				"string",
				"number",
				"boolean"
			].includes(typeof source)) return Schema.const(source).required();
			else if (source[kSchema]) return source;
			else if (typeof source === "function") switch (source) {
				case String: return Schema.string().required();
				case Number: return Schema.number().required();
				case Boolean: return Schema.boolean().required();
				case Function: return Schema.function().required();
				default: return Schema.is(source).required();
			}
			else throw new TypeError(`cannot infer schema from ${source}`);
		};
		Schema.lazy = function lazy(builder) {
			const toJSON = () => {
				if (!schema.inner[kSchema]) {
					schema.inner = schema.builder();
					schema.inner.meta = {
						...schema.meta,
						...schema.inner.meta
					};
				}
				return schema.inner.toJSON();
			};
			const schema = new Schema({
				type: "lazy",
				builder,
				inner: { toJSON }
			});
			return schema;
		};
		Schema.natural = function natural() {
			return Schema.number().step(1).min(0);
		};
		Schema.percent = function percent() {
			return Schema.number().step(.01).min(0).max(1).role("slider");
		};
		Schema.date = function date() {
			return Schema.union([Schema.is(Date), Schema.transform(Schema.string().role("datetime"), (value, options) => {
				const date = new Date(value);
				if (isNaN(+date)) throw new ValidationError(`invalid date "${value}"`, options);
				return date;
			}, true)]);
		};
		Schema.regExp = function regExp(flag = "") {
			return Schema.union([Schema.is(RegExp), Schema.transform(Schema.string().role("regexp", { flag }), (value, options) => {
				try {
					return new RegExp(value, flag);
				} catch (e) {
					throw new ValidationError(e.message, options);
				}
			}, true)]);
		};
		Schema.arrayBuffer = function arrayBuffer(encoding) {
			return Schema.union([
				Schema.is(ArrayBuffer),
				Schema.is(SharedArrayBuffer),
				Schema.transform(Schema.any(), (value, options) => {
					if (Binary.isSource(value)) return Binary.fromSource(value);
					throw new ValidationError(`expected ArrayBufferSource but got ${value}`, options);
				}, true),
				...encoding ? [Schema.transform(Schema.string(), (value, options) => {
					try {
						return encoding === "base64" ? Binary.fromBase64(value) : Binary.fromHex(value);
					} catch (e) {
						throw new ValidationError(e.message, options);
					}
				}, true)] : []
			]);
		};
		Schema.extend("lazy", (data, schema, options, strict) => {
			if (!schema.inner[kSchema]) {
				schema.inner = schema.builder();
				schema.inner.meta = {
					...schema.meta,
					...schema.inner.meta
				};
				validateVolatileSchema(schema.inner, options.path, true);
			}
			return Schema.resolve(data, schema.inner, options, strict);
		});
		Schema.extend("any", (data) => {
			return [data];
		});
		Schema.extend("never", (data, _, options) => {
			throw new ValidationError(`expected nullable but got ${data}`, options);
		});
		Schema.extend("const", (data, { value }, options) => {
			if (deepEqual(data, value)) return [value];
			throw new ValidationError(`expected ${value} but got ${data}`, options);
		});
		function checkWithinRange(data, meta, description, options, skipMin = false) {
			const { max = Infinity, min = -Infinity } = meta;
			if (data > max) throw new ValidationError(`expected ${description} <= ${max} but got ${data}`, options);
			if (data < min && !skipMin) throw new ValidationError(`expected ${description} >= ${min} but got ${data}`, options);
		}
		Schema.extend("string", (data, { meta }, options) => {
			if (typeof data !== "string") throw new ValidationError(`expected string but got ${data}`, options);
			if (meta.pattern) {
				const regexp = new RegExp(meta.pattern.source, meta.pattern.flags);
				if (!regexp.test(data)) throw new ValidationError(`expect string to match regexp ${regexp}`, options);
			}
			checkWithinRange(data.length, meta, "string length", options);
			return [data];
		});
		function decimalShift(data, digits) {
			const str = data.toString();
			if (str.includes("e")) return data * Math.pow(10, digits);
			const index = str.indexOf(".");
			if (index === -1) return data * Math.pow(10, digits);
			const frac = str.slice(index + 1);
			const integer = str.slice(0, index);
			if (frac.length <= digits) return +(integer + frac.padEnd(digits, "0"));
			return +(integer + frac.slice(0, digits) + "." + frac.slice(digits));
		}
		function isMultipleOf(data, min, step) {
			step = Math.abs(step);
			if (!/^\d+\.\d+$/.test(step.toString())) return (data - min) % step === 0;
			const index = step.toString().indexOf(".");
			const digits = step.toString().slice(index + 1).length;
			return Math.abs(decimalShift(data, digits) - decimalShift(min, digits)) % decimalShift(step, digits) === 0;
		}
		Schema.extend("number", (data, { meta }, options) => {
			if (typeof data !== "number") throw new ValidationError(`expected number but got ${data}`, options);
			checkWithinRange(data, meta, "number", options);
			const { step } = meta;
			if (step && !isMultipleOf(data, meta.min ?? 0, step)) throw new ValidationError(`expected number multiple of ${step} but got ${data}`, options);
			return [data];
		});
		Schema.extend("boolean", (data, _, options) => {
			if (typeof data === "boolean") return [data];
			throw new ValidationError(`expected boolean but got ${data}`, options);
		});
		Schema.extend("bitset", (data, { bits, meta }, options) => {
			let value = 0, keys = [];
			if (typeof data === "number") {
				value = data;
				for (const key in bits) if (data & bits[key]) keys.push(key);
			} else if (Array.isArray(data)) {
				keys = data;
				for (const key of keys) {
					if (typeof key !== "string") throw new ValidationError(`expected string but got ${key}`, options);
					if (key in bits) value |= bits[key];
				}
			} else throw new ValidationError(`expected number or array but got ${data}`, options);
			if (value === meta.default) return [value];
			return [value, keys];
		});
		Schema.extend("function", (data, _, options) => {
			if (typeof data === "function") return [data];
			throw new ValidationError(`expected function but got ${data}`, options);
		});
		Schema.extend("is", (data, { constructor }, options) => {
			if (typeof constructor === "function") {
				if (data instanceof constructor) return [data];
				throw new ValidationError(`expected ${constructor.name} but got ${data}`, options);
			} else {
				if (isNullable(data)) throw new ValidationError(`expected ${constructor} but got ${data}`, options);
				let prototype = Object.getPrototypeOf(data);
				while (prototype) {
					if (prototype.constructor?.name === constructor) return [data];
					prototype = Object.getPrototypeOf(prototype);
				}
				throw new ValidationError(`expected ${constructor} but got ${data}`, options);
			}
		});
		function property(data, key, schema, options) {
			try {
				const [value, adapted] = Schema.resolve(data[key], schema, {
					...options,
					path: [...options.path || [], key]
				});
				if (adapted !== void 0) data[key] = adapted;
				return value;
			} catch (e) {
				if (!options?.autofix) throw e;
				delete data[key];
				return schema.meta.volatile ? createVolatile(schema.meta.default) : schema.meta.default;
			}
		}
		Schema.extend("array", (data, { inner, meta }, options) => {
			if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
			checkWithinRange(data.length, meta, "array length", options, !isNullable(inner.meta.default));
			return [data.map((_, index) => property(data, index, inner, options))];
		});
		Schema.extend("dict", (data, { inner, sKey }, options, strict) => {
			if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
			const result = {};
			for (const key in data) {
				let rKey;
				try {
					rKey = Schema.resolve(key, sKey, options)[0];
				} catch (error) {
					if (strict) continue;
					throw error;
				}
				result[rKey] = property(data, key, inner, options);
				data[rKey] = data[key];
				if (key !== rKey) delete data[key];
			}
			return [result];
		});
		Schema.extend("tuple", (data, { list }, options, strict) => {
			if (!Array.isArray(data)) throw new ValidationError(`expected array but got ${data}`, options);
			const result = list.map((inner, index) => property(data, index, inner, options));
			if (strict) return [result];
			result.push(...data.slice(list.length));
			return [result];
		});
		function merge(result, data) {
			for (const key in data) {
				if (key in result) continue;
				result[key] = data[key];
			}
		}
		Schema.extend("object", (data, { dict }, options, strict) => {
			if (!isPlainObject(data)) throw new ValidationError(`expected object but got ${data}`, options);
			const result = {};
			for (const key in dict) {
				const value = property(data, key, dict[key], options);
				if (!isNullable(value) || key in data) result[key] = value;
			}
			if (!strict) merge(result, data);
			return [result];
		});
		Schema.extend("union", (data, { list, toString }, options, strict) => {
			const messages = [];
			for (const inner of list) try {
				return Schema.resolve(data, inner, options, strict);
			} catch (error) {
				messages.push(error);
			}
			throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
		});
		Schema.extend("intersect", (data, { list, toString }, options, strict) => {
			if (!list.length) return [data];
			let result;
			for (const inner of list) {
				const value = Schema.resolve(data, inner, options, true)[0];
				if (isNullable(value)) continue;
				if (isNullable(result)) result = value;
				else if (typeof result !== typeof value) throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
				else if (typeof value === "object") merge(result ??= {}, value);
				else if (result !== value) throw new ValidationError(`expected ${toString()} but got ${JSON.stringify(data)}`, options);
			}
			if (!strict && isPlainObject(data)) merge(result, data);
			return [result];
		});
		Schema.extend("transform", (data, { inner, callback, preserve }, options) => {
			const [result, adapted = data] = Schema.resolve(data, inner, options, true);
			if (preserve) return [callback(result)];
			else return [callback(result), callback(adapted)];
		});
		const formatters = {};
		function defineMethod(name, keys, format) {
			formatters[name] = format;
			Object.assign(Schema, { [name](...args) {
				const schema = new Schema({ type: name });
				keys.forEach((key, index) => {
					switch (key) {
						case "sKey":
							schema.sKey = args[index] ?? Schema.string();
							break;
						case "inner":
							schema.inner = Schema.from(args[index]);
							break;
						case "list":
							schema.list = args[index].map(Schema.from);
							break;
						case "dict":
							schema.dict = mapValues(args[index], Schema.from);
							break;
						case "bits":
							schema.bits = {};
							for (const key in args[index]) {
								if (typeof args[index][key] !== "number") continue;
								schema.bits[key] = args[index][key];
							}
							break;
						case "callback": {
							const callback = schema.callback = args[index];
							callback["toJSON"] ||= () => callback.toString();
							break;
						}
						case "constructor": {
							const constructor = schema.constructor = args[index];
							if (typeof constructor === "function") constructor["toJSON"] ||= () => constructor["name"];
							break;
						}
						default: schema[key] = args[index];
					}
				});
				if (name === "object" || name === "dict") schema.meta.default = {};
				else if (name === "array" || name === "tuple") schema.meta.default = [];
				else if (name === "bitset") schema.meta.default = 0;
				return schema;
			} });
		}
		defineMethod("is", ["constructor"], ({ constructor }) => {
			if (typeof constructor === "function") return constructor.name;
			else return constructor;
		});
		defineMethod("any", [], () => "any");
		defineMethod("never", [], () => "never");
		defineMethod("const", ["value"], ({ value }) => typeof value === "string" ? JSON.stringify(value) : value);
		defineMethod("string", [], () => "string");
		defineMethod("number", [], () => "number");
		defineMethod("boolean", [], () => "boolean");
		defineMethod("bitset", ["bits"], () => "bitset");
		defineMethod("function", [], () => "function");
		defineMethod("array", ["inner"], ({ inner }) => `${inner.toString(true)}[]`);
		defineMethod("dict", ["inner", "sKey"], ({ inner, sKey }) => `{ [key: ${sKey.toString()}]: ${inner.toString()} }`);
		defineMethod("tuple", ["list"], ({ list }) => `[${list.map((inner) => inner.toString()).join(", ")}]`);
		defineMethod("object", ["dict"], ({ dict }) => {
			if (Object.keys(dict).length === 0) return "{}";
			return `{ ${Object.entries(dict).map(([key, inner]) => {
				return `${key}${inner.meta.required ? "" : "?"}: ${inner.toString()}`;
			}).join(", ")} }`;
		});
		defineMethod("union", ["list"], ({ list }, inline) => {
			const result = list.map(({ toString: format }) => format()).join(" | ");
			return inline ? `(${result})` : result;
		});
		defineMethod("intersect", ["list"], ({ list }) => {
			return `${list.map((inner) => inner.toString(true)).join(" & ")}`;
		});
		defineMethod("transform", [
			"inner",
			"callback",
			"preserve"
		], ({ inner }, isInner) => inner.toString(isInner));
		//#endregion
		//#region src/onboarding-config.ts
		/** Public page-bootstrap options shared by the Host and Client halves. */
		/** Validate Host configuration and its public page-bootstrap payload. */
		const Config = Schema.object({ credentialOnboarding: Schema.boolean().default(true) });
		/** Page-global key carrying only the public onboarding options. */
		const ONBOARDING_CONFIG_GLOBAL = "__DSH_MODELS_ONBOARDING__";
		//#endregion
		//#region src/client/index.ts
		/** Dictionary namespace owned by this plugin. */
		const NS = "settings.models";
		/**
		* Refetch the page snapshot only after its first load: an unopened Models
		* page must not fetch on background invalidations.
		* @param controller - the page store.
		*/
		function refreshIfLoaded(controller) {
			if (controller.store.getSnapshot().status === "idle") return;
			controller.load();
		}
		/**
		* Required services (cordis fiber inject). The target slot is declared by
		* ui-settings' apply, whose activation order relative to this one is NOT
		* constrained; registration depends on each slot through `slots.inject()`.
		*/
		const inject = [
			"slots",
			"locale",
			"remote",
			"remote.credentials",
			"remote.llm",
			"remote.settings",
			"remote.session",
			"configForms",
			"settingsSchema",
			"uiWorkspace"
		];
		/**
		* Register the Models section once the `settings.section` declaration is on
		* the ledger, wire its store to the connection, and keep it fresh on every
		* pushed invalidation (settings, credentials, or provider topology).
		* @param ctx - client root context.
		*/
		function apply(ctx) {
			const payload = globalThis[ONBOARDING_CONFIG_GLOBAL];
			const credentialOnboarding = Config(payload === void 0 ? {} : payload).credentialOnboarding && !("dshDesktop" in globalThis);
			ctx.effect(() => ctx.locale.register(NS, {
				zh,
				en
			}), "ui-settings-models: copy dictionaries");
			const schema = createSettingsSchemaOperations(ctx.settingsSchema);
			const operations = createModelsOperations(ctx);
			const controller = new ModelsSettingsStore(ctx, schema, ctx.configForms.describe());
			const t = ctx.locale.bind(NS);
			const injected = () => ({
				controller,
				hooks: { snapshot: controller.store },
				operations,
				schema,
				t
			});
			const deepSeekOnboardingInjected = () => ({
				automatic: credentialOnboarding,
				controller,
				hooks: { models: controller.store },
				operations,
				schema,
				t
			});
			ctx.effect(() => {
				const refreshModels = () => {
					refreshIfLoaded(controller);
				};
				const disposers = [
					operations.providerSave.subscribe(() => {
						controller.syncAccess();
					}),
					ctx.remote.$on("settings/document-updated", () => {
						refreshModels();
					}),
					ctx.remote.$on("credentials/record-updated", refreshModels),
					ctx.remote.$on("credentials/reference-updated", refreshModels),
					ctx.remote.$on("llm/adapters-updated", refreshModels),
					ctx.on("connection/reset", refreshModels)
				];
				controller.syncAccess();
				return () => {
					for (const dispose of disposers) dispose();
				};
			}, "ui-settings-models: pushed invalidations");
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "models",
				order: 10,
				label: () => t("nav"),
				inject: injected,
				children: {
					"settings.models.provider-card": {
						kind: "keyed",
						scope: "root"
					},
					"settings.models.footer": {
						kind: "list",
						scope: "root"
					}
				}
			}, ModelsSection));
			ctx.slots.inject("settings.onboarding", () => ctx.slots.register({
				name: "settings.onboarding",
				id: "deepseek-official",
				children: { "settings.models.sign-in": {
					kind: "single",
					scope: "root"
				} },
				order: 0,
				inject: deepSeekOnboardingInjected
			}, DeepSeekOnboardingDialog));
		}
		//#endregion
		exports.apply = apply;
		exports.inject = inject;
		exports.refreshIfLoaded = refreshIfLoaded;
		return module.exports;
	}
});

//# sourceMappingURL=client.js.map