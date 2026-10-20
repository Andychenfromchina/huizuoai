window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-ui-copy",
  factory: (require) => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require("react");
    const NAMESPACE = "settings.agentPreset";
    const LOCAL_MATERIALS_NAMESPACE = "baishang-local-materials";
    const LOCAL_MATERIALS_FIELD = "root";
    const LOCAL_MATERIALS_LOCALE = "settings.baishang.localMaterials";
    const REQUIRED_DEFAULT_PRESET = "new-media";
    const SWITCH_BLOCK_REASON = "正在切换员工预设，请等待切换完成后再发送。";
    const EMPLOYEE_VERSION = "0.8.152-hrc-beta.2.chrome.1";
    const EMPLOYEE_VERSION_STYLE_ID = "baishang-employee-preset-version";
    const EMPLOYEE_VERSION_STYLE = `._5QVD0a_title::after,.rtSEdW_title::after{content:"版本${EMPLOYEE_VERSION}";color:var(--dsw-alias-state-error-primary,#ff4d4f);font-weight:400;margin-left:8px}`;

    const localMaterialsDictionaries = Object.freeze({
      zh: Object.freeze({
        title: "本地素材",
        description: "设置新媒体员工保存和查找本地素材的根目录。不会自动创建、上传或发布文件。",
        placeholder: "请输入本地素材文件夹的绝对路径",
        save: "保存",
        modify: "修改",
        saving: "保存中…",
        saved: "已保存",
        unavailable: "设置当前不可用",
        readonly: "当前设置文件为只读",
        invalid: "请输入绝对文件夹路径，且不能直接使用文件系统根目录。",
        failed: "保存失败，请检查路径或设置文件。"
      }),
      en: Object.freeze({
        title: "Local materials",
        description: "Set the root folder where the new-media employee saves and finds local materials. This never creates, uploads, or publishes files automatically.",
        placeholder: "Enter the absolute path to your local materials folder",
        save: "Save",
        modify: "Modify",
        saving: "Saving…",
        saved: "Saved",
        unavailable: "Setting unavailable",
        readonly: "Settings document is read-only",
        invalid: "Enter an absolute folder path other than the filesystem root.",
        failed: "Save failed. Check the path or settings document."
      })
    });

    const rowStyle = Object.freeze({
      borderBottom: "1px solid var(--dsw-alias-border-l2)",
      display: "grid",
      gridTemplateColumns: "minmax(160px, 28%) minmax(0, 1fr)",
      alignItems: "flex-start",
      columnGap: 16,
      rowGap: 8,
      padding: "16px 0"
    });
    const textStyle = Object.freeze({ minWidth: 0, paddingRight: 24 });
    const titleStyle = Object.freeze({ color: "var(--dsw-alias-label-primary)", fontSize: 14, lineHeight: "22px" });
    const descriptionStyle = Object.freeze({ color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px", marginTop: 4 });
    const controlsStyle = Object.freeze({ width: "100%", minWidth: 0, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" });
    const inputStyle = Object.freeze({ boxSizing: "border-box", minWidth: 0, flex: 1, height: 36, border: "1px solid var(--dsw-alias-border-l2)", borderRadius: 8, background: "var(--dsw-alias-bg-module-platform)", color: "var(--dsw-alias-label-primary)", padding: "0 12px", font: "inherit", fontSize: 13, outline: "none" });
    const buttonStyle = Object.freeze({ height: 36, border: "none", borderRadius: 18, padding: "0 14px", background: "var(--dsw-alias-bg-module-platform)", color: "var(--dsw-alias-label-primary)", font: "inherit", fontSize: 13, cursor: "pointer" });
    const statusStyle = Object.freeze({ width: "100%", color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" });
    const errorStyle = Object.freeze({ ...statusStyle, color: "var(--dsw-alias-state-error-primary)" });

    const expectedZh = Object.freeze({
      title: "Agent 预设",
      error: "无法加载 Agent 预设。",
      seatHint: "即将开始的这个会话所用的 Agent 预设",
      headerHint: "本会话运行的 Agent 预设，开始时即固定",
      nav: "Agent 预设",
      sectionIntro: "预设即一个会话的 Agent 所运行的插件组装 —— 它的工具、提示词与能力。复制一份既有预设改成自己的，或用「创造模式」让 Agent 帮你创建。",
      presetStandardName: "标准模式",
      presetCodeName: "PTC 模式",
      presetCodeDescription: "具备标准模式的全部能力，并通过 Code Mode SDK 呈现工具，让模型用一个 TypeScript 程序组合多步操作。",
      presetMinimalName: "极简模式",
      presetCordisName: "创造模式",
      presetCordisDescription: "用于创建自定义 Agent preset：具备标准模式的全部能力，并提供运行时检查、插件实验和 preset 创作指导。",
      creatorDraft: "用「创造模式」创作自定义预设"
    });

    const employeeZh = Object.freeze({
      title: "员工预设",
      error: "无法加载员工预设。",
      seatHint: "即将开始的这个会话所用的员工预设",
      headerHint: "本会话运行的员工预设，开始时即固定",
      nav: "员工预设",
      sectionIntro: "预设即一个会话的 Agent 所运行的插件组装 —— 它的工具、提示词与能力。复制一份既有预设改成自己的，或用「创造员工」让 Agent 帮你创建。",
      presetStandardName: "标准员工",
      presetCodeName: "PTC 员工",
      presetCodeDescription: "具备标准员工的全部能力，并通过 Code Mode SDK 呈现工具，让模型用一个 TypeScript 程序组合多步操作。",
      presetMinimalName: "极简员工",
      presetCordisName: "创造员工",
      presetCordisDescription: "用于创建自定义 Agent preset：具备标准员工的全部能力，并提供运行时检查、插件实验和 preset 创作指导。",
      creatorDraft: "用「创造员工」创作自定义预设"
    });

    // RC1 renamed Code to Ptc and removed the old General-row title key.
    const { title: _oldTitle, presetCodeName: _oldCodeName, presetCodeDescription: _oldCodeDescription, ...sharedExpectedZh } = expectedZh;
    const { title: _oldEmployeeTitle, presetCodeName: _oldEmployeeCodeName, presetCodeDescription: _oldEmployeeCodeDescription, ...sharedEmployeeZh } = employeeZh;
    const expectedRc1Zh = Object.freeze({
      ...sharedExpectedZh,
      presetPtcName: "PTC 模式",
      presetPtcDescription: "功能完整的编码 Agent，但默认不提供 workflow 工具；其他工具通过 PTC 模式 SDK 呈现，让模型用一个 TypeScript 程序组合多步操作。"
    });
    const employeeRc1Zh = Object.freeze({
      ...sharedEmployeeZh,
      presetPtcName: "PTC 员工",
      presetPtcDescription: "功能完整的编码员工，但默认不提供 workflow 工具；其他工具通过 PTC 模式 SDK 呈现，让模型用一个 TypeScript 程序组合多步操作。"
    });
    const copyProfiles = [
      { expected: expectedZh, employee: employeeZh },
      { expected: expectedRc1Zh, employee: employeeRc1Zh }
    ];

    function matches(dictionary, expected) {
      return Object.keys(expected).every((key) => dictionary[key] === expected[key]);
    }

    function installEmployeeCopy(locale, warn = console.warn) {
      let disposed = false;
      let publishing = false;
      let ownsPatch = false;
      let previous = null;
      let applied = null;

      const publish = () => {
        if (typeof locale?.publish !== "function" || typeof locale?.getLocale !== "function") return;
        publishing = true;
        try {
          locale.publish(locale.getLocale().active, false);
        } finally {
          publishing = false;
        }
      };

      const ensure = () => {
        if (disposed || publishing) return false;
        const dictionary = locale?.dicts?.get?.(NAMESPACE)?.get?.("zh");
        if (!dictionary || typeof dictionary !== "object") return false;
        if (copyProfiles.some(({ employee }) => matches(dictionary, employee))) return true;
        const profile = copyProfiles.find(({ expected }) => matches(dictionary, expected));
        if (!profile) {
          warn("[百商AI] 员工预设文案未应用：DSH 上游文案结构已变化。");
          return false;
        }
        previous = Object.fromEntries(Object.keys(profile.employee).map((key) => [key, dictionary[key]]));
        applied = profile.employee;
        Object.assign(dictionary, applied);
        ownsPatch = true;
        publish();
        return true;
      };

      ensure();
      const unsubscribe = typeof locale?.subscribe === "function"
        ? locale.subscribe(() => ensure())
        : () => {};
      queueMicrotask(() => ensure());

      return () => {
        if (disposed) return;
        disposed = true;
        unsubscribe();
        const dictionary = locale?.dicts?.get?.(NAMESPACE)?.get?.("zh");
        if (ownsPatch && previous && dictionary && matches(dictionary, applied)) {
          Object.assign(dictionary, previous);
          publish();
        }
      };
    }

    /**
     * Add the employee version to the fixed legacy General row and RC1 preset
     * section title. These selectors are verified against those two bundles,
     * not a promise about future builds. CSS also covers React rerenders.
     */
    function installEmployeeVersionBadge(documentLike = globalThis.document, warn = console.warn) {
      if (
        !documentLike ||
        typeof documentLike.createElement !== "function" ||
        typeof documentLike.getElementById !== "function" ||
        typeof documentLike.head?.appendChild !== "function"
      ) {
        warn("[百商AI] 员工预设版本号未显示：当前客户端文档结构不可用。");
        return () => {};
      }
      const existing = documentLike.getElementById(EMPLOYEE_VERSION_STYLE_ID);
      if (existing) {
        if (existing.textContent !== EMPLOYEE_VERSION_STYLE) {
          warn("[百商AI] 员工预设版本号未显示：样式标识已被其他内容占用。");
        }
        return () => {};
      }
      const style = documentLike.createElement("style");
      style.id = EMPLOYEE_VERSION_STYLE_ID;
      style.textContent = EMPLOYEE_VERSION_STYLE;
      documentLike.head.appendChild(style);
      return () => {
        if (
          documentLike.getElementById(EMPLOYEE_VERSION_STYLE_ID) === style &&
          style.textContent === EMPLOYEE_VERSION_STYLE
        ) {
          style.remove();
        }
      };
    }

    /**
     * Keep the composer inert while a blank session is being recomposed.
     *
     * DSH rc.2 stages the hero preset choice through an async
     * `agentPreset.select` request.  The chooser itself becomes busy, but the
     * composer remains sendable.  A fast submit can therefore start the old
     * preset before the Host confirms the requested one.  This guard wraps only
     * that public client API and releases its block after the Host event or the
     * session summary proves the requested preset is active.
     *
     * The same controller repairs one old, still-blank session when the global
     * default is `new-media`.  DSH may reuse a blank session created before the
     * default changed; a blank session has no conversation to preserve, so it is
     * the narrow safe point at which to align it with the current default.
     */
    function installPresetSwitchGuard({ api, conversation, sessions, remote }, warn = console.warn) {
      const legacy = !remote?.agentPresets && !!api?.agentPresets;
      const presetApi = legacy ? api.agentPresets : remote?.agentPresets;
      const resultOf = (response) => legacy ? response?.result : response;
      const presetOf = (summary) => legacy ? summary?.agentPreset : summary?.projectionValues?.agentPreset;
      const blocks = conversation?.blocks;
      const list = sessions?.list;
      const originalSelect = presetApi?.select;
      const selectDescriptor = presetApi && Object.getOwnPropertyDescriptor(presetApi, "select");
      if (selectDescriptor?.get?.baishangPresetGuard) throw new Error("PRESET_GUARD_ALREADY_INSTALLED");
      if (selectDescriptor?.get && !selectDescriptor.configurable) throw new Error("PRESET_GUARD_NONCONFIGURABLE");
      if (
        !presetApi ||
        typeof originalSelect !== "function" ||
        typeof presetApi.list !== "function" ||
        !blocks ||
        typeof blocks.set !== "function" ||
        typeof blocks.storeFor !== "function" ||
        !list ||
        typeof list.getSnapshot !== "function" ||
        typeof list.subscribe !== "function"
      ) {
        warn("[百商AI] 员工预设切换保护未应用：DSH 客户端服务结构已变化。");
        return () => {};
      }

      let disposed = false;
      let defaultPreset;
      const pending = new Map();
      const blockLeases = new Map();
      const observedBlank = new Set();
      const explicitSelection = new Set();

      const summaryFor = (sessionId) => list.getSnapshot()?.byId?.[sessionId];

      const acquireBlock = (sessionId) => {
        const existing = blockLeases.get(sessionId);
        if (existing !== undefined) {
          existing.enforce();
          return;
        }
        const store = blocks.storeFor(sessionId);
        if (typeof store?.getSnapshot !== "function" || typeof store?.subscribe !== "function") {
          throw new Error("preset switch composer block store is unavailable");
        }
        const lease = {
          active: true,
          enforcing: false,
          ownBlock: { reason: SWITCH_BLOCK_REASON },
          previous: store.getSnapshot(),
          unsubscribe: () => {},
          enforce: () => {}
        };
        lease.enforce = () => {
          if (!lease.active || lease.enforcing) return;
          const current = store.getSnapshot();
          if (current === lease.ownBlock) return;
          lease.previous = current;
          lease.enforcing = true;
          try {
            blocks.set(sessionId, lease.ownBlock);
          } finally {
            lease.enforcing = false;
          }
        };
        lease.unsubscribe = store.subscribe(() => lease.enforce());
        blockLeases.set(sessionId, lease);
        lease.enforce();
      };

      const releaseBlock = (sessionId) => {
        const lease = blockLeases.get(sessionId);
        if (lease === undefined) return;
        const current = blocks.storeFor(sessionId).getSnapshot();
        lease.active = false;
        lease.unsubscribe();
        blockLeases.delete(sessionId);
        if (current === lease.ownBlock) blocks.set(sessionId, lease.previous);
      };

      const finish = (sessionId, operation = pending.get(sessionId)) => {
        if (operation !== undefined && pending.get(sessionId) !== operation) return;
        pending.delete(sessionId);
        releaseBlock(sessionId);
      };

      const fail = (sessionId, operation = pending.get(sessionId)) => {
        if (operation !== undefined && pending.get(sessionId) !== operation) return;
        pending.delete(sessionId);
      };

      const confirm = (sessionId, operation) => {
        if (pending.get(sessionId) !== operation) return;
        operation.confirmed = true;
        if (operation.requestSettled && operation.succeeded) finish(sessionId, operation);
      };

      const reconcile = () => {
        if (disposed) return;
        for (const [sessionId, operation] of pending) {
          const summary = summaryFor(sessionId);
          if (summary === undefined) finish(sessionId, operation);
          else if (presetOf(summary) === operation.target) confirm(sessionId, operation);
          else if (summary.blank !== true) fail(sessionId, operation);
        }
      };

      const invokeWithGuard = async (invoke, args) => {
        const sessionId = legacy ? args[0]?.sessionId : args[0];
        const target = legacy ? args[0]?.agentPreset : args[1];
        if (typeof sessionId !== "string" || typeof target !== "string") {
          return invoke(...args);
        }
        if (pending.has(sessionId)) {
          throw new Error("该会话已有员工预设切换正在等待 Host 确认，请完成后再重试。");
        }
        const operation = {
          target,
          requestSettled: false,
          confirmed: false
        };
        pending.set(sessionId, operation);
        try {
          acquireBlock(sessionId);
          const response = await invoke(...args);
          operation.succeeded = resultOf(response)?.ok === true;
          operation.requestSettled = true;
          if (pending.get(sessionId) === operation) {
            if (!operation.succeeded) fail(sessionId, operation);
            else if (operation.confirmed) finish(sessionId, operation);
            else reconcile();
          }
          return response;
        } catch (error) {
          operation.requestSettled = true;
          if (pending.get(sessionId) === operation) fail(sessionId, operation);
          if (!disposed && !operation.confirmed && !blockLeases.has(sessionId)) {
            try {
              acquireBlock(sessionId);
            } catch {}
          }
          throw error;
        }
      };

      const selectWithGuard = (...args) => invokeWithGuard((...values) => originalSelect.apply(presetApi, values), args);

      const wrappedSelect = (...args) => {
        const sessionId = legacy ? args[0]?.sessionId : args[0];
        if (typeof sessionId === "string") explicitSelection.add(sessionId);
        return selectWithGuard(...args);
      };
      // RC generated Remote methods are getter-only. Assignment silently fails
      // in a bundled non-strict factory; replace only a configurable accessor.
      const guardedGetter = function () {
        const receiver = this;
        const original = selectDescriptor.get.call(receiver);
        return (...args) => {
          const sessionId = legacy ? args[0]?.sessionId : args[0];
          if (typeof sessionId === "string") explicitSelection.add(sessionId);
          return invokeWithGuard((...values) => original.apply(receiver, values), args);
        };
      };
      guardedGetter.baishangPresetGuard = true;
      if (selectDescriptor?.get && selectDescriptor.configurable) {
        Object.defineProperty(presetApi, "select", { ...selectDescriptor, get: guardedGetter });
      } else {
        presetApi.select = wrappedSelect;
      }
      const ownsSelect = () => selectDescriptor?.get
        ? Object.getOwnPropertyDescriptor(presetApi, "select")?.get === guardedGetter
        : presetApi.select === wrappedSelect;
      if (!ownsSelect()) throw new Error("PRESET_GUARD_INSTALL_FAILED");

      const repairCurrentBlank = () => {
        if (disposed || defaultPreset !== REQUIRED_DEFAULT_PRESET) return;
        const snapshot = list.getSnapshot();
        const sessionId = snapshot?.current;
        const summary = sessionId === undefined ? undefined : snapshot.byId?.[sessionId];
        if (
          sessionId === undefined ||
          summary === undefined ||
          summary.blank !== true ||
          presetOf(summary) !== "minimal" ||
          pending.has(sessionId) ||
          explicitSelection.has(sessionId) ||
          observedBlank.has(sessionId)
        ) return;
        observedBlank.add(sessionId);
        selectWithGuard(...(legacy ? [{ sessionId, agentPreset: REQUIRED_DEFAULT_PRESET }] : [sessionId, REQUIRED_DEFAULT_PRESET])).catch((error) => {
          warn(`[百商AI] 旧空白会话未能切换到新媒体员工：${error instanceof Error ? error.message : String(error)}`);
        });
      };

      const unsubscribeList = list.subscribe(() => {
        reconcile();
        repairCurrentBlank();
      });
      const unsubscribeSelected = typeof remote?.$on === "function"
        ? remote.$on("agent-preset/selected", (sessionId, agentPreset) => {
            const operation = pending.get(sessionId);
            if (operation?.target === agentPreset) confirm(sessionId, operation);
          })
        : () => {};

      let rosterRequest;
      try {
        rosterRequest = legacy ? presetApi.list({}) : presetApi.list();
      } catch (error) {
        warn(`[百商AI] 无法读取员工预设默认值：${error instanceof Error ? error.message : String(error)}`);
      }
      Promise.resolve(rosterRequest).then((response) => {
        if (disposed || resultOf(response)?.ok !== true) return;
        defaultPreset = resultOf(response).value.presets.find((preset) => preset.isDefault)?.id;
        repairCurrentBlank();
      }).catch((error) => {
        warn(`[百商AI] 无法读取员工预设默认值：${error instanceof Error ? error.message : String(error)}`);
      });

      return () => {
        if (disposed) return;
        disposed = true;
        unsubscribeList();
        unsubscribeSelected();
        if (ownsSelect()) {
          if (selectDescriptor?.get) Object.defineProperty(presetApi, "select", selectDescriptor);
          else presetApi.select = originalSelect;
        }
        for (const sessionId of [...blockLeases.keys()]) finish(sessionId);
        pending.clear();
      };
    }

    function decodeLocalMaterialsSettings(section) {
      if (!section || typeof section !== "object" || Array.isArray(section)) return undefined;
      const root = section[LOCAL_MATERIALS_FIELD];
      if (typeof root !== "string" || root.length === 0) return undefined;
      return { [LOCAL_MATERIALS_FIELD]: root };
    }

    function validLocalMaterialsInput(value) {
      if (typeof value !== "string") return false;
      const candidate = value.trim();
      if (!candidate.startsWith("/") || candidate === "/" || /[\u0000-\u001f\u007f]/u.test(candidate)) return false;
      return candidate.length <= 4096;
    }

    function LocalMaterialsRow({ settings, t }) {
      const snapshot = React.useSyncExternalStore(
        (listener) => settings.subscribe(listener),
        () => settings.getSnapshot(),
        () => settings.getSnapshot()
      );
      const current = snapshot.value?.[LOCAL_MATERIALS_FIELD] ?? "";
      const [draft, setDraft] = React.useState(current);
      const [phase, setPhase] = React.useState("idle");
      React.useEffect(() => {
        setDraft(current);
        setPhase("idle");
      }, [current]);

      const save = async () => {
        const candidate = draft.trim();
        if (!validLocalMaterialsInput(candidate)) {
          setPhase("invalid");
          return;
        }
        setPhase("saving");
        try {
          await settings.set(LOCAL_MATERIALS_FIELD, candidate);
          setPhase("saved");
        } catch {
          setPhase("failed");
        }
      };

      const unavailable = snapshot.status !== "ready";
      const readonly = snapshot.status === "ready" && !snapshot.writable;
      const disabled = unavailable || readonly || phase === "saving" || draft.trim() === current;
      let status;
      let statusIsError = false;
      if (unavailable) status = t("unavailable");
      else if (readonly) status = t("readonly");
      else if (phase === "invalid") {
        status = t("invalid");
        statusIsError = true;
      } else if (phase === "failed") {
        status = t("failed");
        statusIsError = true;
      } else if (phase === "saved") status = t("saved");

      return React.createElement("div", { style: rowStyle },
        React.createElement("div", { style: textStyle },
          React.createElement("div", { style: titleStyle }, t("title")),
          React.createElement("div", { style: descriptionStyle }, t("description"))
        ),
        React.createElement("div", { style: controlsStyle },
          React.createElement("input", {
            type: "text",
            value: draft,
            disabled: unavailable || readonly,
            placeholder: t("placeholder"),
            "aria-label": t("title"),
            style: inputStyle,
            onChange: (event) => {
              setDraft(event.target.value);
              setPhase("idle");
            },
            onKeyDown: (event) => {
              if (event.key === "Enter" && !disabled) {
                event.preventDefault();
                void save();
              }
            }
          }),
          React.createElement("button", {
            type: "button",
            disabled,
            style: { ...buttonStyle, cursor: disabled ? "default" : "pointer", opacity: disabled ? 0.55 : 1 },
            onClick: () => void save()
          }, phase === "saving" ? t("saving") : t(current ? "modify" : "save")),
          status ? React.createElement("div", {
            role: statusIsError ? "alert" : "status",
            style: statusIsError ? errorStyle : statusStyle
          }, status) : null
        )
      );
    }

    function installLocalMaterialsSettings(ctx) {
      const settings = ctx.settingsScope.bind({
        namespace: LOCAL_MATERIALS_NAMESPACE,
        decode: decodeLocalMaterialsSettings
      });
      ctx.effect(
        () => ctx.locale.register(LOCAL_MATERIALS_LOCALE, localMaterialsDictionaries),
        "baishang-ui-copy: local materials dictionaries"
      );
      return ctx.slots.inject("settings.general.item", () => ctx.slots.register({
        name: "settings.general.item",
        id: "baishang-local-materials",
        order: 30,
        locale: LOCAL_MATERIALS_LOCALE,
        inject: () => ({ settings })
      }, LocalMaterialsRow));
    }


    // Stage-A-only build. This notice is not an egress or model-call guard.
    // T5 must bind this package to T6's verified isolation before deployment.
    function installStageANotice(document) {
      if (!document?.body) return () => {};
      const id = "baishang-stage-a-notice";
      if (document.getElementById(id)) return () => {};
      const notice = document.createElement("div");
      notice.id = id;
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-live", "polite");
      notice.textContent = "独立内测：真实模型未接入；发布、付费及共享浏览器未开放；旧会话未迁移。";
      Object.assign(notice.style, {
        flex: "none", width: "100%", boxSizing: "border-box",
        padding: "8px 14px", borderRadius: "8px", fontSize: "13px", lineHeight: "1.5",
        background: "var(--dsw-alias-bg-layer-2, #fff7ed)",
        color: "var(--dsw-alias-label-primary, #7c2d12)",
        border: "1px solid var(--dsw-alias-border-l4, #fed7aa)",
        pointerEvents: "none", textAlign: "center"
      });
      // Let the notice occupy its own row; the native App keeps the remaining height.
      const style = document.createElement("style");
      style.textContent = "body:has(>#baishang-stage-a-notice){display:flex;flex-direction:column}body:has(>#baishang-stage-a-notice)>#root{flex:1;min-height:0;height:0}";
      document.head.appendChild(style);
      document.body.prepend(notice);
      return () => { notice.remove(); style.remove(); };
    }

    const inject = ["locale", "conversation", "sessions", "connection", "remote", "remote.agentPresets", "slots", "settingsScope"];
    function apply(ctx) {
      ctx.effect(() => installStageANotice(globalThis.document), "baishang-ui-copy: stage A availability");
      ctx.effect(
        () => installEmployeeCopy(ctx.locale),
        "baishang-ui-copy: employee preset wording"
      );
      ctx.effect(
        () => installEmployeeVersionBadge(globalThis.document),
        "baishang-ui-copy: employee preset version badge"
      );
      ctx.effect(
        () => installPresetSwitchGuard({
          api: ctx.connection?.api,
          conversation: ctx.conversation,
          sessions: ctx.sessions,
          remote: ctx.remote
        }),
        "baishang-ui-copy: preset switch composer guard"
      );
      ctx.effect(
        () => installLocalMaterialsSettings(ctx),
        "baishang-ui-copy: local materials general setting"
      );
    }

    exports.LOCAL_MATERIALS_FIELD = LOCAL_MATERIALS_FIELD;
    exports.LOCAL_MATERIALS_LOCALE = LOCAL_MATERIALS_LOCALE;
    exports.LOCAL_MATERIALS_NAMESPACE = LOCAL_MATERIALS_NAMESPACE;
    exports.LocalMaterialsRow = LocalMaterialsRow;
    exports.EMPLOYEE_VERSION = EMPLOYEE_VERSION;
    exports.EMPLOYEE_VERSION_STYLE = EMPLOYEE_VERSION_STYLE;
    exports.EMPLOYEE_VERSION_STYLE_ID = EMPLOYEE_VERSION_STYLE_ID;
    exports.installStageANotice = installStageANotice;
    exports.apply = apply;
    exports.decodeLocalMaterialsSettings = decodeLocalMaterialsSettings;
    exports.employeeZh = employeeZh;
    exports.expectedZh = expectedZh;
    exports.employeeRc1Zh = employeeRc1Zh;
    exports.expectedRc1Zh = expectedRc1Zh;
    exports.inject = inject;
    exports.installEmployeeCopy = installEmployeeCopy;
    exports.installEmployeeVersionBadge = installEmployeeVersionBadge;
    exports.installLocalMaterialsSettings = installLocalMaterialsSettings;
    exports.installPresetSwitchGuard = installPresetSwitchGuard;
    exports.localMaterialsDictionaries = localMaterialsDictionaries;
    exports.REQUIRED_DEFAULT_PRESET = REQUIRED_DEFAULT_PRESET;
    exports.SWITCH_BLOCK_REASON = SWITCH_BLOCK_REASON;
    exports.validLocalMaterialsInput = validLocalMaterialsInput;
    return module.exports;
  }
});
