window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-local-materials-settings",
  factory: (require) => {
    const React = require("react");
    const LOCAL_MATERIALS_NAMESPACE = "baishang-local-materials-settings";
    const LOCAL_MATERIALS_FIELD = "defaultRoot";
    const LOCAL_MATERIALS_LOCALE = "settings.baishang.localMaterials";
    const dictionaries = {
      zh: {
        title: "本地素材", description: "设置新媒体员工保存和查找本地素材的根目录。不会自动创建、上传或发布文件。",
        placeholder: "请输入本地素材文件夹的绝对路径", save: "保存", saving: "保存中…", saved: "设置已保存；目录可用性未验证。",
        unavailable: "设置当前不可用", readonly: "当前设置文件为只读", dirty: "有未保存的修改",
        invalid: "请输入规范的绝对文件夹路径，且不能直接使用文件系统根目录。",
        failed: "保存未确认，草稿已保留。可先核对保存结果。",
        check: "核对保存结果（保留草稿）", checked: "已读取最新设置，草稿已保留。请核对后再保存。",
        currentMatches: "当前已保存设置与草稿一致；目录可用性未验证。", storedRoot: "核对时的已保存目录：",
        refused: "设置服务未接受本次修改。", mismatch: "保存返回后，当前设置与本次修改不一致。", transport: "未收到完整保存回执，不能确认本次结果。",
        reload: "重新加载", reloading: "加载中…", reloadFailed: "重新加载失败，草稿已保留。",
        readFailed: "读取设置失败，本次未发起保存；草稿已保留。",
        discard: "放弃草稿并重新加载", discardQuestion: "放弃当前草稿并重新加载已保存的设置？", leaveQuestion: "本地素材设置尚未保存，确定离开？", cancel: "继续编辑"
      },
      en: {
        title: "Local materials", description: "Set the root folder where the new-media employee saves and finds local materials. This never creates, uploads, or publishes files automatically.",
        placeholder: "Enter the absolute path to your local materials folder", save: "Save", saving: "Saving…", saved: "Setting saved; folder availability has not been verified.",
        unavailable: "Setting unavailable", readonly: "Settings document is read-only", dirty: "Unsaved changes",
        invalid: "Enter a normalized absolute folder path other than the filesystem root.",
        failed: "Save was not confirmed. Your draft is preserved. Check the saved setting first.",
        check: "Check saved setting (keep draft)", checked: "Latest setting read. Your draft is preserved; review it before saving again.",
        currentMatches: "The current saved setting matches your draft; folder availability is unverified.", storedRoot: "Saved folder at last check: ",
        refused: "The settings service did not accept this change.", mismatch: "The current setting did not match this change after saving.", transport: "A complete save receipt was not received; this result is unknown.",
        reload: "Reload", reloading: "Loading…", reloadFailed: "Reload failed. Your draft is preserved.",
        readFailed: "The setting could not be read. No save was sent; your draft is preserved.",
        discard: "Discard draft and reload", discardQuestion: "Discard this draft and reload the saved setting?", leaveQuestion: "Local material settings have unsaved changes. Leave this page?", cancel: "Keep editing"
      }
    };

    const rowStyle = Object.freeze({ display: "flex", flexDirection: "column", height: "100%", minHeight: 0, minWidth: 0 });
    const contentStyle = Object.freeze({ flex: "1 1 0", minHeight: 0, overflow: "auto", padding: "4px 0 16px" });
    const titleStyle = Object.freeze({ display: "block", color: "var(--dsw-alias-label-primary)", fontSize: 14, lineHeight: "22px", marginBottom: 8 });
    const footerStyle = Object.freeze({ flex: "0 0 auto", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px 12px", borderTop: "1px solid var(--dsw-alias-border-l3)", paddingTop: 10, background: "var(--dsw-alias-bg-layer-1)" });
    const footerStatusStyle = Object.freeze({ flex: "1 1 160px", minWidth: 0, overflowWrap: "anywhere" });
    const actionsStyle = Object.freeze({ flex: "1 1 50%", minWidth: 0, display: "flex", justifyContent: "flex-end", gap: 8, flexWrap: "wrap" });
    const inputStyle = Object.freeze({ boxSizing: "border-box", minWidth: 0, width: "100%", flexBasis: "100%", height: 36, border: "1px solid var(--dsw-alias-border-l2)", borderRadius: 8, background: "var(--dsw-alias-bg-module-platform)", color: "var(--dsw-alias-label-primary)", padding: "0 12px", font: "inherit", fontSize: 13 });
    const buttonStyle = Object.freeze({ minHeight: 36, maxWidth: "100%", whiteSpace: "normal", border: "none", borderRadius: 18, padding: "0 14px", background: "var(--dsw-alias-bg-module-platform)", color: "var(--dsw-alias-label-primary)", font: "inherit", fontSize: 13, cursor: "pointer" });
    const statusStyle = Object.freeze({ width: "100%", color: "var(--dsw-alias-label-tertiary)", fontSize: 12, lineHeight: "18px" });
    const errorStyle = Object.freeze({ ...statusStyle, color: "var(--dsw-alias-state-error-primary)" });

    function decodeLocalMaterialsSettings(section) {
      if (!section || typeof section !== "object" || Array.isArray(section)) return undefined;
      const root = section[LOCAL_MATERIALS_FIELD];
      if (!validLocalMaterialsInput(root)) return undefined;
      return { [LOCAL_MATERIALS_FIELD]: root };
    }

    function validLocalMaterialsInput(value) {
      if (typeof value !== "string") return false;
      const candidate = value;
      if (!candidate.startsWith("/") || candidate === "/" || /[\u0000-\u001f\u007f]/u.test(candidate)) return false;
      return candidate.length <= 4096 && candidate === candidate.trim() &&
        !candidate.split("/").slice(1).some(part => !part || part === "." || part === "..");
    }

    // Keep the draft local while the owning page keeps this slot mounted across tabs.
    // Only configForms owns persistence; accepted mutations require matching readback.
    function LocalMaterialsRow({ useLocalMaterials, read, mutate, readMirror, refresh, registerLeaveGuard, t }) {
      const snapshot = useLocalMaterials(value => value);
      const current = decodeLocalMaterialsSettings(snapshot.value)?.[LOCAL_MATERIALS_FIELD] ?? "";
      const [edit, setEdit] = React.useState(() => ({
        value: current, base: current, revision: snapshot.revision, phase: "idle", confirm: false
      }));
      const operation = React.useRef(null);
      const writeUncertain = React.useRef(false);
      const mounted = React.useRef(false);
      const readAttempt = React.useRef(0);
      const leaveGuard = React.useRef(() => true);
      React.useEffect(() => registerLeaveGuard?.(() => leaveGuard.current()), [registerLeaveGuard]);
      React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; operation.current = null; };
      }, []);
      React.useEffect(() => {
        // The shared form can predate settings readiness; read once when first shown.
        // Catch synchronous service errors too, so the renderer does not retire this slot.
        const attempt = ++readAttempt.current;
        let active = true;
        void (async () => {
          try {
            if (read().status !== "ready") await refresh();
          } catch {
            if (active && mounted.current && attempt === readAttempt.current) {
              setEdit((old) => ({ ...old, phase: "reloadFailed" }));
            }
          }
        })();
        return () => { active = false; };
      }, []);
      React.useEffect(() => {
        if (snapshot.status !== "ready" || operation.current) return;
        setEdit((old) => {
          if (old.value !== old.base) return old;
          if (old.base === current && old.revision === snapshot.revision) return old;
          return { value: current, base: current, revision: snapshot.revision, phase: "idle", confirm: false };
        });
      }, [current, snapshot.revision, snapshot.status]);
      const unavailable = snapshot.status !== "ready" || snapshot.revision === undefined;
      const readonly = !unavailable && !snapshot.writable;
      const busy = edit.phase === "saving" || edit.phase === "reloading";
      const dirty = edit.value !== edit.base;
      const disabled = unavailable || readonly || busy || writeUncertain.current || edit.value === edit.base;
      leaveGuard.current = () => {
        if (operation.current || busy || writeUncertain.current) return false;
        return !dirty || window.confirm(t("leaveQuestion"));
      };
      const isActive = (request) => mounted.current && operation.current === request;

      const save = async () => {
        if (!mounted.current || operation.current) return;
        if (writeUncertain.current) return;
        ++readAttempt.current;
        let live;
        try {
          live = read();
        } catch {
          setEdit((old) => ({ ...old, phase: "readFailed", confirm: false }));
          return;
        }
        if (live.status !== "ready" || !live.writable || edit.revision === undefined || !dirty) return;
        const candidate = edit.value;
        if (!validLocalMaterialsInput(candidate)) {
          setEdit((old) => ({ ...old, phase: "invalid", confirm: false }));
          return;
        }
        const request = {};
        operation.current = request;
        writeUncertain.current = true;
        setEdit((old) => ({ ...old, phase: "saving", confirm: false }));
        try {
          const accepted = await mutate(
            [{ op: "set", path: [LOCAL_MATERIALS_FIELD], value: candidate }], edit.revision);
          if (!isActive(request)) return;
          const fresh = read();
          if (!accepted) {
            writeUncertain.current = false;
            setEdit((old) => ({ ...old, phase: "failed", reason: "refused" }));
            return;
          }
          if (fresh.status !== "ready" ||
              fresh.value?.[LOCAL_MATERIALS_FIELD] !== candidate ||
              fresh.revision === undefined || fresh.revision === edit.revision) {
            setEdit((old) => ({ ...old, phase: "failed", reason: "mismatch" }));
            return;
          }
          writeUncertain.current = false;
          setEdit({ value: candidate, base: candidate, revision: fresh.revision, phase: "saved", confirm: false });
        } catch {
          if (isActive(request)) setEdit((old) => ({ ...old, phase: "failed", reason: "transport" }));
        } finally {
          if (isActive(request)) operation.current = null;
        }
      };
      const reload = async (discard = false, preserveDraft = false) => {
        if (!mounted.current || operation.current) return;
        if (dirty && discard !== true && !preserveDraft) {
          setEdit((old) => ({ ...old, confirm: true }));
          return;
        }
        const request = {};
        operation.current = request;
        ++readAttempt.current;
        setEdit((old) => ({ ...old, phase: "reloading", confirm: false }));
        try {
          await refresh();
          if (!isActive(request)) return;
          const fresh = read();
          const mirrored = readMirror();
          const row = mirrored.view?.namespaces.find(value => value.ns === LOCAL_MATERIALS_NAMESPACE);
          const decoded = decodeLocalMaterialsSettings(row?.value);
          const effective = decodeLocalMaterialsSettings(fresh.value);
          if (mirrored.error !== null || fresh.status !== "ready" || fresh.revision === undefined ||
              !decoded || row.revision !== fresh.revision ||
              decoded[LOCAL_MATERIALS_FIELD] !== effective?.[LOCAL_MATERIALS_FIELD]) {
            setEdit((old) => ({ ...old, phase: "reloadFailed" }));
            return;
          }
          writeUncertain.current = false;
          const saved = effective[LOCAL_MATERIALS_FIELD];
          // A read confirms current Host state, not which attempted write produced it.
          // Keep the draft and use this revision for a later explicit CAS-protected save.
          setEdit((old) => ({ value: preserveDraft ? old.value : saved, base: saved, revision: fresh.revision,
            phase: preserveDraft ? old.value === saved ? "currentMatches" : "checked" : "idle", confirm: false,
            ...(preserveDraft ? { storedRoot: saved } : {}) }));
        } catch {
          if (isActive(request)) setEdit((old) => ({ ...old, phase: "reloadFailed" }));
        } finally {
          if (isActive(request)) operation.current = null;
        }
      };
      const error = ["invalid", "failed", "reloadFailed", "readFailed"].includes(edit.phase);
      let status = error ? edit.phase : unavailable ? "unavailable" : readonly ? "readonly" : edit.phase;
      if (!["unavailable", "readonly", "invalid", "failed", "reloadFailed", "readFailed", "saved", "checked", "currentMatches"].includes(status)) status = dirty ? "dirty" : null;
      return React.createElement("div", { style: rowStyle },
        React.createElement("div", { style: contentStyle },
          React.createElement("label", { style: titleStyle }, t("title"),
          React.createElement("input", {
            type: "text", value: edit.value, disabled: unavailable || readonly || busy || writeUncertain.current,
            placeholder: t("placeholder"), "aria-label": t("title"), style: inputStyle,
            onChange: (event) => {
              if (operation.current || writeUncertain.current) return;
              setEdit((old) => ({ ...old, value: event.target.value, phase: "idle", confirm: false }));
            },
            onKeyDown: (event) => { if (event.key === "Enter" && !disabled) { event.preventDefault(); void save(); } }
          }))),
        React.createElement("footer", { style: footerStyle },
          React.createElement("div", { style: footerStatusStyle },
            status ? React.createElement("div", { role: error ? "alert" : "status", style: error ? errorStyle : statusStyle }, t(status),
              status === "failed" && edit.reason ? " " + t(edit.reason) : null) : null,
            edit.storedRoot ? React.createElement("div", { style: statusStyle }, t("storedRoot"), edit.storedRoot) : null,
            edit.confirm ? React.createElement("div", { style: statusStyle }, t("discardQuestion")) : null),
          React.createElement("div", { style: actionsStyle },
            edit.confirm ? React.createElement("div", { role: "group", "aria-label": t("discardQuestion"), style: actionsStyle },
              React.createElement("button", { type: "button", disabled: busy, style: buttonStyle, onClick: () => void reload(true) }, t("discard")),
              React.createElement("button", { type: "button", disabled: busy, style: buttonStyle, onClick: () => setEdit((old) => ({ ...old, confirm: false })) }, t("cancel"))) : null,
            (writeUncertain.current || ["failed", "reloadFailed", "readFailed", "checked"].includes(edit.phase))
              ? React.createElement("button", { type: "button", disabled: busy, style: buttonStyle, onClick: () => void reload(false, true) }, t("check")) : null,
            React.createElement("button", { type: "button", disabled: busy, style: buttonStyle, onClick: () => void reload() }, t(edit.phase === "reloading" ? "reloading" : "reload")),
            React.createElement("button", { type: "button", disabled, style: buttonStyle, onClick: () => void save() }, t(edit.phase === "saving" ? "saving" : "save")))));

    }

    const inject = ["locale", "slots", "configForms", "layout", "uiWorkspace"];
    function apply(ctx) {
      const settings = ctx.configForms.get(LOCAL_MATERIALS_NAMESPACE);
      const mirror = ctx.configForms.describe();
      ctx.effect(() => ctx.locale.register(LOCAL_MATERIALS_LOCALE, dictionaries), "local materials locale");
      ctx.effect(() => ctx.slots.inject("settings.video.localMaterials", () => ctx.slots.register({
        name: "settings.video.localMaterials",
        locale: LOCAL_MATERIALS_LOCALE, inject: () => ({
          hooks: { localMaterials: settings },
          read: () => settings.getSnapshot(),
          mutate: (operations, revision) => settings.mutate(operations, revision, { rejectUncertain: true }),
          readMirror: () => mirror.getSnapshot(),
          refresh: () => ctx.configForms.refresh(),
          registerLeaveGuard: (guard) => {
            const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
            return ctx.layout.registerNavigationGuard(() => {
              const current = ctx.uiWorkspace.directoryAccess.getSnapshot();
              if (!current.allowed || current.generation !== access.generation || current.ownerKey !== access.ownerKey) return true;
              return guard();
            });
          }
        })
      }, LocalMaterialsRow)), "local materials setting");
    }
    return { inject, apply, LocalMaterialsRow, decodeLocalMaterialsSettings, validLocalMaterialsInput };
  }
});
