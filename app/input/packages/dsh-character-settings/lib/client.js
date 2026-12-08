window.__ModuleLoader__.load({
  id: "@baishang-ai/dsh-character-settings",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const React = require("react");
    const h = React.createElement;
    const { createSnapshotStore } = require("@deepseek-ai/dsh-client-store");
    const NAMESPACE = "settings.baishangCharacters";
    const ROUTE = "/api/baishang/characters";
    const REFERENCE_IMAGE_ROUTE = `${ROUTE}/reference-image`;
    const MAX_REFERENCE_IMAGE_BYTES = 10 * 1024 * 1024;
    const NEW_ROLE = "__new__";

    const VIDEO_ROUTE = "/api/baishang/video-providers";
    const FLASH_MODEL = "doubao-seedance-2-5-flash-261115";
    const VIDEO_MODELS = [FLASH_MODEL, "doubao-seedance-2-5-260628", "doubao-seedance-2-0-260128"];
    const videoModelLabel = model => ({
      [FLASH_MODEL]: "Seedance 2.5 Flash", [VIDEO_MODELS[1]]: "Seedance 2.5", [VIDEO_MODELS[2]]: "Seedance 2.0"
    })[model] ?? model;
    const profileDraft = (profile, defaults) => ({
      name: profile?.name ?? "", model: profile?.model ?? FLASH_MODEL, endpointId: profile?.endpointId ?? "",
      ...(profile?.flashPreset || (!profile && defaults) ? {flashPreset:{...(profile?.flashPreset ?? defaults)}} : {})
    });

    function FlashControls({ preset, change, disabled, t }) {
      const label = value => ({adaptive:t("presetAdaptive"), fixed:t("presetFixed"), auto:t("presetAuto"),
        on:t("presetOn"),off:t("presetOff")})[value] ?? value;
      const options = (key, values, selected, select) => h("div", {className:"bs-preset-options"},
        values.map(value => h("label", {className:"bs-preset-option", key:String(value)},
          h("input", {type:"radio", name:"flash-"+key, value:String(value), checked:value===selected,
            onChange:()=>select(value), disabled}), h("span", null,
            key==="ratio" && h("i",{"aria-hidden":true,className:"bs-aspect-icon",style:{aspectRatio:value==="adaptive"?"1":value.replace(":","/")}}),
            key==="seconds"?String(value)+"s":label(value)))));
      const group = (key,title,...children) => h("fieldset",{className:"bs-preset-group",key},h("legend",null,t(title)),...children);
      const set = (key,value) => change({...preset,[key]:value});
      const secondsTrack = React.useRef(null);
      const [arrows,setArrows] = React.useState({earlier:false,later:false});
      const updateArrows = () => {
        const track=secondsTrack.current;
        if (track?.clientWidth) setArrows({earlier:track.scrollLeft>1,later:track.scrollLeft+track.clientWidth<track.scrollWidth-1});
      };
      const alignSeconds = () => {
        const track=secondsTrack.current, selected=track?.querySelector("input:checked")?.parentElement;
        if (!selected || !track.clientWidth) return;
        const left=selected.getBoundingClientRect().left-track.getBoundingClientRect().left;
        if (left<0) track.scrollLeft+=left;
        else if (left+selected.offsetWidth>track.clientWidth) track.scrollLeft+=left+selected.offsetWidth-track.clientWidth;
        updateArrows();
      };
      React.useLayoutEffect(()=>{
        alignSeconds();
        window.addEventListener("resize",alignSeconds);
        return ()=>window.removeEventListener("resize",alignSeconds);
      },[preset.seconds,preset.duration]);
      const scrollSeconds = direction => {
        const track=secondsTrack.current;
        if (track) { track.scrollLeft+=direction*track.clientWidth; updateArrows(); }
      };
      return h("details",{className:"bs-flash-controls",onToggle:event=>{if(event.currentTarget.open)alignSeconds();},
        onKeyDown:event=>{
          if(event.key==="Escape" && event.currentTarget.open){
            event.preventDefault();event.currentTarget.open=false;event.currentTarget.querySelector("summary").focus();
          }
        }},
        h("summary",null,h("strong",null,t("presetTitle")),h("span",{className:"bs-flash-summary"},[
          label(preset.ratio),preset.resolution.toUpperCase(),preset.format.toUpperCase(),
          preset.duration===-1?t("presetAuto"):preset.duration+t("presetSec"),t(preset.generateAudio?"presetVoiced":"presetSilent"),preset.count+t("presetItems")
        ].join("｜"))),
        group("ratio","presetRatio",options("ratio",["21:9","16:9","4:3","1:1","3:4","9:16","adaptive"],preset.ratio,v=>set("ratio",v))),
        group("resolution","presetResolution",options("resolution",["480P","720P"],preset.resolution.toUpperCase(),v=>set("resolution",v.toLowerCase()))),
        group("format","presetFormat",options("format",["MP4","MOV"],preset.format.toUpperCase(),v=>set("format",v.toLowerCase()))),
        group("duration","presetDuration",options("duration",["fixed","auto"],preset.duration===-1?"auto":"fixed",v=>set("duration",v==="auto"?-1:preset.seconds)),
          preset.duration!==-1 && h("div",{className:"bs-seconds-picker"},
            h("button",{type:"button",disabled:!arrows.earlier,"aria-label":t("shorterDurations"),onClick:()=>scrollSeconds(-1)},"‹"),
            h("div",{ref:secondsTrack,onScroll:updateArrows,className:"bs-seconds-track"},options("seconds",Array.from({length:27},(_,i)=>i+4),preset.seconds,v=>change({...preset,seconds:v,duration:v}))),
            h("button",{type:"button",disabled:!arrows.later,"aria-label":t("longerDurations"),onClick:()=>scrollSeconds(1)},"›"))),
        group("sound","presetAudio",options("audio",["on","off"],preset.generateAudio?"on":"off",v=>set("generateAudio",v==="on"))),
        group("count","presetCount",options("count",[1,2,3,4,5,6,7,8],preset.count,v=>set("count",v))));
    }
    async function videoCatalog(signal) {
      const response = await fetch(VIDEO_ROUTE, { cache: "no-store", credentials: "same-origin", signal });
      const body = await response.json();
      if (!response.ok || !body.ok || typeof body.revision !== "string" || !Array.isArray(body.providers)) throw new Error("catalog");
      return body;
    }

    const roleVideoProfile = (catalog, binding) => catalog?.providers.find(item => binding?.arkProviderConfigId
        ? item.id === binding.arkProviderConfigId && item.credentialRef === binding.arkProviderCredentialRef
        : item.id === catalog.defaultConfigId);
    const manualArkRole = character => character && !character.builtinAssets && !character.publicAssets && !character.providerSelection
      && (character.roleType === "real" || character.personConfigured);
    function RoleVideoModel({ catalog, binding, disabled, openSection, t }) {
      const profile = roleVideoProfile(catalog, binding);
      const available = profile?.credential?.configured === true && VIDEO_MODELS.includes(profile.model);
      return h("div", { className: "bs-section-copy" },
        binding ? h("p", null, t("videoModel") + ": " + (available ? t("videoArk") + " · " + videoModelLabel(profile.model)
          : t(catalog ? binding.arkProviderConfigId ? "videoOldBinding" : "roleVideoDefaultMissing" : "videoLoadFailed"))) : null,
        h("button", { type: "button", className: "bs-button bs-button-secondary", disabled,
          onClick: () => openSection("models") }, t("roleChangeVideoModel")));
    }

    function ProviderImpact({ profile, revision, busy, openSection, t }) {
      const [opened, setOpened] = React.useState(false), [result, setResult] = React.useState(null);
      React.useEffect(() => {
        setResult(null);
        if (!opened || busy) return;
        const control = new AbortController();
        const timer = setTimeout(() => { setResult({ revision, error: true }); control.abort(); }, 15000);
        void fetch(ROUTE + '?view=provider-impact&input=' + encodeURIComponent(JSON.stringify({ configId: profile.id })),
          { cache: 'no-store', credentials: 'same-origin', signal: control.signal }).then(async response => {
          const body = await response.json(), data = body.data;
          if (!response.ok || body.ok !== true || data?.configId !== profile.id) throw new Error('IMPACT_UNAVAILABLE');
          if (!control.signal.aborted) setResult({ revision, data });
        }).catch(() => { if (!control.signal.aborted) setResult({ revision, error: true }); })
          .finally(() => clearTimeout(timer));
        return () => { clearTimeout(timer); control.abort(); };
      }, [opened, profile.id, revision, busy]);
      const data = !busy && result?.revision === revision ? result.data : null;
      const group = (key, idKey, section, scope) => {
        const value = data?.[key];
        const known = value?.state === 'complete' && value.scope === scope && Number.isSafeInteger(value.count)
          && value.count >= 0 && Array.isArray(value.items) && value.count === value.items.length
          && value.items.every(item => typeof item.name === 'string' && typeof item.reason === 'string'
            && typeof item[idKey] === 'string' && item[idKey].length > 0 && item[idKey].length <= 128
            && item.locator?.section === section && item.locator[idKey] === item[idKey]);
        return h('div', { key }, h('h5', null, t(key === 'roles' ? 'impactRoles' : 'impactPlans'), ' · ', known ? value.count : t('impactUnknown')),
          known ? h('ul', null, value.items.map(item => h('li', { key: item[idKey] },
            h('button', { type: 'button', className: 'bs-button bs-button-secondary', disabled: busy || !openSection,
              onClick: () => openSection('characters', { [idKey]: item[idKey] }) }, item.name),
            h('p', null, t(['CREDENTIAL_CHANGE_REQUIRES_RECHECK', 'CREDENTIAL_REFERENCE_CHANGED', 'PROVIDER_BINDING_CHANGED', 'PROVIDER_REMOVED', 'PROVIDER_IMPACT_UNAVAILABLE'].includes(item.reason)
              ? item.reason : 'PROVIDER_IMPACT_UNAVAILABLE'))))) : h('p', null, t('impactUnavailable')));
      };
      return h('div', null,
        h('button', { type: 'button', className: 'bs-button bs-button-secondary', disabled: busy,
          'aria-expanded': opened, onClick: () => setOpened(value => !value) }, t('impactInspect')),
        opened ? h('section', { 'aria-label': t('impactInspect') },
          h('p', null, t('impactScope')),
          !data ? h('p', { role: 'status' }, t(result?.error ? 'impactUnavailable' : 'loading')) : null,
          data?.providerState !== 'complete' ? h('p', null, t('PROVIDER_IMPACT_UNAVAILABLE')) : null,
          group('roles', 'roleId', 'character', 'current-member-role-catalog'),
          group('plans', 'draftId', 'video-generation', 'current-member-generation-drafts')) : null);
    }


    // The editable draft is independent of immutable submitted attempts. Keys stay in memory.
    function createProviderSave(ctx) {
      const access = () => ctx.uiWorkspace.directoryAccess.getSnapshot();
      const pausedKey = createSnapshotStore(null);
      const editorOf = row => row?.editor ?? (row && { editing: row.editing, draft: row.draft });
      const keyBinding = (who, row) => JSON.stringify([who.ownerKey, who.generation, editorOf(row), row?.operationId]);
      const clearPausedKey = () => pausedKey.set(null);
      const capture = () => {
        const value = access();
        if (!value.allowed || !value.ownerKey || !value.generation) throw new Error('memberUnavailable');
        return { ownerKey: value.ownerKey, generation: value.generation };
      };
      const check = expected => {
        const now = capture();
        if (now.ownerKey !== expected.ownerKey || now.generation !== expected.generation) throw new Error('memberUnavailable');
      };
      const storageKey = who => 'baishang.video-provider-save.v1:' + encodeURIComponent(who.ownerKey);
      const validDraft = value => value && typeof value.name === 'string' && value.name.length <= 64
        && VIDEO_MODELS.includes(value.model) && typeof value.endpointId === 'string' && value.endpointId.length <= 103;
      const validEditor = value => value && typeof value.editing === 'string' && value.editing.length <= 128 && validDraft(value.draft);
      const validPending = (value, op) => value && value.operationId === op
        && ['pending', 'active', 'superseded'].includes(value.status) && typeof value.configId === 'string'
        && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.configId)
        && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.revision)
        && /^BAISHANG_VIDEO_[0-9A-F]{32}_API_KEY$/.test(value.credentialRef) && typeof value.requiresWrite === 'boolean'
        && (!Object.hasOwn(value, 'baseActiveRevision') || value.baseActiveRevision === null
          || (typeof value.baseActiveRevision === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.baseActiveRevision)))
        && (value.status !== 'superseded' || (typeof value.supersededByOperationId === 'string'
          && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.supersededByOperationId) && value.supersededByOperationId !== op));
      const phases = ['draft','prepareUnknown','prepared','writeUnknown','credentialSaved','activateUnknown','active','superseded'];
      const validAttempt = row => validEditor(row) && phases.includes(row.phase)
        && (row.operationId === null || (typeof row.operationId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(row.operationId)))
        && (row.phase === 'draft' || (typeof row.revision === 'string' && /^[a-f0-9]{64}$/.test(row.revision) && row.operationId))
        && (row.pending === null || validPending(row.pending, row.operationId))
        && (['draft','prepareUnknown'].includes(row.phase) || row.pending)
        && (row.rotateCredential === undefined || row.rotateCredential === null || typeof row.rotateCredential === 'boolean');
      const read = who => {
        check(who);
        try {
          const raw = localStorage.getItem(storageKey(who));
          if (raw === null) return null;
          if (raw.length > 8192) throw new Error();
          const row = JSON.parse(raw);
          if (row.version !== 1 || !validAttempt(row) || (row.editor != null && !validEditor(row.editor))
            || (row.previous != null && (!validAttempt(row.previous) || !row.previous.operationId
              || (row.previous.pending ? row.previous.pending.status !== 'pending'
                || !Object.hasOwn(row.previous.pending, 'baseActiveRevision') : row.previous.phase !== 'prepareUnknown')
              || row.phase !== 'prepareUnknown' || row.pending !== null
              || row.previous.operationId === row.operationId || row.previous.previous != null))) throw new Error();
          return row;
        } catch { throw new Error('videoJournalUnavailable'); }
      };
      const readOriginal = (who, operationId, pending) => {
        const row = read(who);
        if (!operationId || row?.operationId !== operationId
          || (pending && ['configId','revision','credentialRef','requiresWrite'].some(key => row.pending?.[key] !== pending[key])))
          throw new Error('videoOperationConflict');
        return row;
      };
      const copyDraft = draft => ({ name: draft.name, model: draft.model, endpointId: draft.endpointId,
        ...(draft.flashPreset ? {flashPreset:Object.fromEntries(['ratio','resolution','format','duration','seconds','generateAudio','count'].map(k=>[k,draft.flashPreset[k]]))} : {}) });
      const copyAttempt = row => ({ editing: row.editing, draft: copyDraft(row.draft), operationId: row.operationId,
        revision: row.revision, phase: row.phase, rotateCredential: row.rotateCredential ?? null,
        pending: row.pending && { operationId: row.pending.operationId, status: row.pending.status,
          configId: row.pending.configId, revision: row.pending.revision,
          credentialRef: row.pending.credentialRef, requiresWrite: row.pending.requiresWrite,
          ...(Object.hasOwn(row.pending, 'baseActiveRevision') ? { baseActiveRevision: row.pending.baseActiveRevision } : {}),
          ...(row.pending.status === 'superseded' ? { supersededByOperationId: row.pending.supersededByOperationId } : {}) } });
      const write = (who, row) => {
        check(who);
        const editor = editorOf(row);
        const copy = { version: 1, ...copyAttempt(row),
          editor: { editing: editor.editing, draft: copyDraft(editor.draft) },
          previous: row.previous ? copyAttempt(row.previous) : null };
        try {
          const raw = JSON.stringify(copy); localStorage.setItem(storageKey(who), raw);
          if (localStorage.getItem(storageKey(who)) !== raw) throw new Error();
        } catch { throw new Error('videoJournalUnavailable'); }
        check(who); return copy;
      };
      const locked = async (who, run) => {
        if (!navigator.locks?.request) throw new Error('videoJournalUnavailable');
        return navigator.locks.request(storageKey(who), async () => { check(who); return run(); });
      };
      const bounded = async promise => {
        let timer;
        try { return await Promise.race([promise, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('videoSaveUnknown')), 15000);
        })]); } finally { clearTimeout(timer); }
      };
      const post = async (who, payload) => {
        check(who);
        const response = await bounded(fetch(VIDEO_ROUTE, { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }));
        check(who); const body = await bounded(response.json()); check(who);
        if (payload.action === 'read-operation' && response.status === 404 && body?.ok === false
          && body.error?.code === 'OPERATION_NOT_FOUND') throw new Error('videoOriginalAbsent');
        if (!response.ok || body?.ok !== true) {
          const error = new Error(body?.error?.code === 'MODEL_MISMATCH' ? 'videoEndpointWrong' : response.status === 409 ? 'videoConflict' : response.status === 403 ? 'videoRequestDenied' : 'videoSaveUnknown');
          error.code = body?.error?.code; throw error;
        }
        if (!/^[a-f0-9]{64}$/.test(body.revision) || !validPending(body.pending, payload.operationId)) throw new Error('videoSaveUnknown');
        return body;
      };
      const credentialStatus = async (who, row) => {
        check(who);
        if (typeof ctx.remote.credentials.queryWrite !== 'function') throw new Error('videoSecureUnavailable');
        const result = await bounded(ctx.remote.credentials.queryWrite(row.pending.credentialRef, row.operationId)); check(who);
        if (!result?.ok || result.value?.ref !== row.pending.credentialRef || result.value?.operationId !== row.operationId
          || !['confirmed','not-attempted','unknown','denied','locked','cancelled'].includes(result.value.status)) throw new Error('videoSecureUnavailable');
        return result.value.status;
      };
      const writeCredential = async (who, row, key) => {
        if (row.pending.requiresWrite) {
          if (!key) throw new Error('videoKeyRequired');
          if (key.length < 16 || key.length > 4096 || /[\u0000-\u001f\u007f]/.test(key)) throw new Error('videoInvalid');
          row = write(who, { ...row, phase: 'writeUnknown' });
          let result;
          try { result = await bounded(ctx.remote.credentials.set(row.pending.credentialRef, key, row.operationId)); }
          catch { check(who); throw new Error('videoWriteUnknown'); }
          check(who);
          if (!result?.ok) throw new Error(result?.error?.message === 'SECURE_STORAGE_UNAVAILABLE' ? 'videoSecureUnavailable' : 'videoWriteUnknown');
          if (await credentialStatus(who, row) !== 'confirmed') throw new Error('videoWriteUnknown');
        }
        return write(who, { ...row, phase: 'credentialSaved' });
      };
      const lookup = async (who, row) => {
        const result = await post(who, { action: 'read-operation', operationId: row.operationId });
        if (row.previous?.pending && result.pending.configId !== row.previous.pending.configId)
          throw new Error('videoSaveUnknown');
        if (row.pending && (['configId','revision','credentialRef','requiresWrite'].some(k => row.pending[k] !== result.pending[k])
          || (Object.hasOwn(row.pending, 'baseActiveRevision') && row.pending.baseActiveRevision !== result.pending.baseActiveRevision)))
          throw new Error('videoSaveUnknown');
        if (row.editing !== 'new' && result.pending.configId !== row.editing) throw new Error('videoSaveUnknown');
        return { ...row, previous: null, revision: result.revision, pending: result.pending,
          phase: result.pending.status === 'active' ? 'active' : result.pending.status === 'superseded' ? 'superseded'
            : row.phase === 'prepareUnknown' ? 'prepared' : row.phase };
      };
      const prepare = async (who, row) => {
        const previous = row.previous?.pending;
        const result = await post(who, { action: previous ? 'replace-pending' : row.editing === 'new' ? 'create' : 'update',
          operationId: row.operationId, expectedRevision: row.revision,
          name: row.draft.name.trim(), model: row.draft.model, endpointId: row.draft.endpointId.trim() || null,
          ...(row.draft.flashPreset ? {flashPreset:row.draft.flashPreset} : {}),
          ...(previous ? { previousOperationId: row.previous.operationId, configId: previous.configId,
            pendingRevision: previous.revision, baseActiveRevision: previous.baseActiveRevision, rotateCredential: row.rotateCredential }
            : row.editing === 'new' ? { kind: 'volcengine-ark' } : { id: row.editing, rotateCredential: row.rotateCredential }) });
        if (previous && result.pending.configId !== previous.configId) throw new Error('videoSaveUnknown');
        if (row.editing !== 'new' && result.pending.configId !== row.editing) throw new Error('videoSaveUnknown');
        return write(who, { ...row, previous: null, pending: result.pending, revision: result.revision,
          phase: result.pending.status === 'active' ? 'active' : result.pending.status === 'superseded' ? 'superseded' : 'prepared' });
      };
      const sameDraft = (row, editing, draft) => row.editing === editing && JSON.stringify(row.draft) === JSON.stringify(draft);
      const finish = async (who, row, editing, draft, key, keyChanged, onKeySubmitted) => {
        if (row.phase === 'active') return row;
        if (row.phase === 'superseded') throw new Error('videoOperationConflict');
        // Never finish an abandoned submitted value using the current edited payload or Key.
        if (!sameDraft(row, editing, draft) || (keyChanged && ['writeUnknown','credentialSaved','activateUnknown'].includes(row.phase)))
          throw new Error('videoPendingChanged');
        if (row.pending.requiresWrite) {
          const status = await credentialStatus(who, row);
          if (status === 'confirmed') {
            if (keyChanged) throw new Error('videoPendingChanged');
            row = write(who, { ...row, phase: 'credentialSaved' });
          }
          else if (row.phase === 'prepared' && status === 'not-attempted') {
            if (key) onKeySubmitted?.();
            row = await writeCredential(who, row, key);
          }
          else throw new Error('videoWriteUnknown');
        } else {
          if (keyChanged || key) throw new Error('videoPendingChanged');
          row = write(who, { ...row, phase: 'credentialSaved' });
        }
        row = write(who, { ...row, phase: 'activateUnknown' });
        const result = await post(who, { action: 'activate', operationId: row.operationId, expectedRevision: row.revision });
        if (result.pending.status !== 'active' || ['configId','revision','credentialRef','requiresWrite'].some(k => row.pending[k] !== result.pending[k]))
          throw new Error('videoSaveUnknown');
        return write(who, { ...row, pending: result.pending, revision: result.revision, phase: 'active' });
      };
      return {
        capture, check, read, editorOf, clearPausedKey,
        pause: (who, editing, draft, operation, key, keyChanged = false) => {
          const row = operation?.operationId ? readOriginal(who, operation.operationId, operation.pending) : read(who);
          if (!row || JSON.stringify(editorOf(row)) !== JSON.stringify({ editing, draft })
            || (!operation?.operationId && row.operationId)) throw new Error('videoOperationConflict');
          pausedKey.set({ binding: keyBinding(who, row), key, keyChanged });
        },
        restoreKey: (who, row) => {
          check(who);
          return row && pausedKey.getSnapshot()?.binding === keyBinding(who, row) ? pausedKey.getSnapshot().key : '';
        },
        restoreKeyChanged: (who, row) => {
          check(who);
          return row && pausedKey.getSnapshot()?.binding === keyBinding(who, row) ? pausedKey.getSnapshot().keyChanged : false;
        },
        edit: (who, editing, draft, intent = {}) => locked(who, () => {
          if (!validEditor({ editing, draft })) throw new Error('videoInvalid');
          const prior = read(who);
          if (Object.hasOwn(intent, 'operationId') && (prior?.operationId ?? null) !== intent.operationId)
            throw new Error('videoOperationConflict');
          return write(who, prior?.operationId && !(intent.fresh && prior.phase === 'active')
            ? { ...prior, editor: { editing, draft } }
            : { editing, draft, editor: { editing, draft }, operationId: null, revision: null, phase: 'draft', pending: null });
        }),
        save: (who, editing, draft, revision, key, onOperation, intent = {}) => locked(who, async () => {
          let row = read(who);
          if (!row || JSON.stringify(editorOf(row)) !== JSON.stringify({ editing, draft })
            || (Object.hasOwn(intent, 'operationId') && row.operationId !== intent.operationId)) throw new Error('videoOperationConflict');
          if (!validDraft(draft) || !draft.name.trim() || (draft.endpointId.trim() && !/^ep-[a-zA-Z0-9-]{1,100}$/.test(draft.endpointId.trim()))
            || (key && (key.length < 16 || key.length > 4096 || /[\u0000-\u001f\u007f]/.test(key)))) throw new Error('videoInvalid');
          let keyChanged = intent.keyChanged ?? Boolean(key);
          const start = async (target, expectedRevision, previous = null) => {
            if (!/^[a-f0-9]{64}$/.test(expectedRevision)) throw new Error('videoConflict');
            if (target === 'new' && !key) throw new Error('videoKeyRequired');
            row = write(who, { editing: target, draft, editor: { editing: target, draft }, operationId: crypto.randomUUID(),
              revision: expectedRevision, phase: 'prepareUnknown', pending: null, rotateCredential: Boolean(key), previous });
            onOperation?.(row.operationId, true);
            try { row = await prepare(who, row); }
            catch (reason) {
              // Only this fresh id's first request can be retired by a precise pre-write rejection.
              if (previous?.pending && reason?.code === 'OPERATION_ALREADY_ACTIVE') {
                row = write(who, { ...previous, editor: { editing: target, draft } });
                onOperation?.(row.operationId, false);
                row = write(who, { ...await lookup(who, row), editor: { editing: target, draft } });
                if (row.phase !== 'active') throw new Error('videoSaveUnknown');
                return start(target === 'new' ? row.pending.configId : target, row.revision);
              }
              if (reason?.code === 'REVISION_CONFLICT' || reason?.code === 'MODEL_MISMATCH') {
                row = write(who, previous ? { ...previous, editor: { editing: target, draft } }
                  : { editing: target, draft, editor: { editing: target, draft },
                    operationId: null, revision: null, phase: 'draft', pending: null });
                onOperation?.(row.operationId, false);
              }
              throw reason;
            }
            return finish(who, row, target, draft, key, false, intent.onKeySubmitted);
          };
          if (row.phase === 'draft') {
            check(who); const catalog = await bounded(videoCatalog()); check(who);
            return start(editing, catalog.revision);
          }
          if (row.phase === 'prepareUnknown' && row.previous?.pending) {
            try { row = write(who, await lookup(who, row)); }
            catch (reason) {
              if (reason?.message !== 'videoOriginalAbsent') throw reason;
              const previous = await lookup(who, row.previous);
              if (previous.phase === 'active') {
                // The delayed replacement can no longer supersede an active operation.
                row = write(who, { ...previous, editor: editorOf(row) });
                keyChanged ||= Boolean(key);
                onOperation?.(row.operationId, false);
              } else if (previous.phase === 'superseded') {
                if (previous.pending.supersededByOperationId !== row.operationId) throw new Error('videoOperationConflict');
                row = write(who, await lookup(who, row));
              } else {
                // Retry only this fixed request; keep its original CAS and submitted draft.
                row = await prepare(who, row);
              }
            }
          } else if (row.phase === 'prepareUnknown' && !row.pending) {
            // Capture CAS before absence; refreshing it after the 404 could admit two creates.
            check(who); const catalog = await bounded(videoCatalog()); check(who);
            try { row = write(who, await lookup(who, row)); }
            catch (reason) {
              if (reason?.message !== 'videoOriginalAbsent') throw reason;
              if (!row.previous) return start(editing, catalog.revision, row);
              try {
                row = write(who, { ...await lookup(who, row.previous), editor: editorOf(row) });
                keyChanged ||= Boolean(key);
                onOperation?.(row.operationId, false);
              } catch (previousError) {
                if (previousError?.message !== 'videoOriginalAbsent') throw previousError;
                // At most two unresolved attempts. Replay only the immutable replacement.
                if (!sameDraft(row, editing, draft) || (row.editing !== 'new' && row.rotateCredential !== Boolean(key)))
                  throw new Error('videoPendingChanged');
                row = await prepare(who, row);
              }
            }
          } else if (row.phase !== 'active') {
            row = write(who, await lookup(who, row));
          }
          onOperation?.(row.operationId);
          if (row.phase === 'active') {
            if (sameDraft(row, editing, draft) && !keyChanged) return row;
            const target = editing === 'new' && row.editing === 'new' ? row.pending.configId : editing;
            return start(target, row.revision);
          }
          const replace = () => {
            if (row.pending?.status !== 'pending' || !Object.hasOwn(row.pending, 'baseActiveRevision'))
              throw new Error('videoSaveUnknown');
            if (row.editing !== editing && row.pending.configId !== editing) throw new Error('videoOperationConflict');
            if (row.pending.baseActiveRevision === null && !key) throw new Error('videoKeyRequired');
            return start(editing, row.revision, row);
          };
          if (row.phase === 'superseded') throw new Error('videoOperationConflict');
          if (!sameDraft(row, editing, draft) || keyChanged) return replace();
          const phase = row.phase;
          try { return await finish(who, row, editing, draft, key, false, intent.onKeySubmitted); }
          catch (reason) {
            // A later user Save may replace an unresolved write; never retry it with set.
            // If this call just attempted its first write, retain that unknown outcome first.
            if (reason?.message === 'videoWriteUnknown' && phase !== 'prepared') return replace();
            throw reason;
          }
        }),
      };
    }

    // Guard the real layout boundary; browser reload uses its native warning.
    function useEditorLeaveGuard(registerLeaveGuard, guard, protectedEdit) {
      React.useLayoutEffect(() => registerLeaveGuard?.(guard), [registerLeaveGuard, guard]);
      React.useEffect(() => {
        if (!protectedEdit) return;
        const unload = event => { event.preventDefault(); event.returnValue = ''; };
        window.addEventListener('beforeunload', unload);
        return () => window.removeEventListener('beforeunload', unload);
      }, [protectedEdit]);
    }

    function VideoProviderSection(props) {
      const access = props.useMemberAccess(value => value);
      return access.allowed ? h(VideoProviders, { ...props, key: JSON.stringify([access.ownerKey, access.generation]) })
        : h('p', { role: 'status' }, props.t('memberUnavailable'));
    }

    function VideoProviders({ providerSave, openSection, registerLeaveGuard, t }) {
      const invalidEndpoint = value => Boolean(value.trim() && !/^ep-[a-zA-Z0-9-]{1,100}$/.test(value.trim()));
      const operationText = row => t(row.phase === 'active' ? 'videoSaved' : 'videoOriginalUnconfirmed');
      const [owner] = React.useState(() => providerSave.capture());
      const [restored] = React.useState(() => { try { return providerSave.read(owner); } catch { return { invalid: true }; } });
      const restoredEditor = providerSave.editorOf(restored);
      const [operation, setOperation] = React.useState(restored?.operationId ? restored : null);
      const [catalog, setCatalog] = React.useState(null);
      const [loading, setLoading] = React.useState(true);
      const [busy, setBusy] = React.useState(false);
      const [error, setError] = React.useState(restored?.invalid ? t("videoJournalUnavailable") : null);
      const [feedback, setFeedback] = React.useState(null);
      const [editing, setEditing] = React.useState(restored?.phase === 'active' ? null : restoredEditor?.editing ?? null);
      const [draft, setDraft] = React.useState(restoredEditor?.draft ?? { name: "", model: VIDEO_MODELS[0], endpointId: "" });
      const [keyDraft, setKeyDraft] = React.useState(() => providerSave.restoreKey(owner, restored));
      const [keyChanged, setKeyChanged] = React.useState(() => providerSave.restoreKeyChanged(owner, restored));
      const [editorHidden, setEditorHidden] = React.useState(false);
      const [removeArmed, setRemoveArmed] = React.useState(null);
      const [advancedOpen, setAdvancedOpen] = React.useState(() => invalidEndpoint(restoredEditor?.draft?.endpointId ?? ""));
      const [endpointError, setEndpointError] = React.useState(() => invalidEndpoint(restoredEditor?.draft?.endpointId ?? ""));
      const locked = React.useRef(false);
      const requestVersion = React.useRef(0);
      const alive = React.useRef(true);
      const currentProvider = catalog?.providers.find(profile => profile.id === editing);
      const originalDraft = profileDraft(currentProvider,catalog?.flashDefaults);
      const pendingOperation = Boolean(operation && operation.phase !== 'active');
      const [replaceKey,setReplaceKey] = React.useState(false);
      const [reloadTarget,setReloadTarget] = React.useState(null);
      const dirty = Boolean(keyDraft || replaceKey || (editing && JSON.stringify(draft) !== JSON.stringify(originalDraft)));
      useEditorLeaveGuard(registerLeaveGuard, () => {
        if (locked.current || busy) { window.alert(t('videoOperationBusy')); return false; }
        if (!dirty && !pendingOperation) return true;
        if (!window.confirm(t(keyDraft ? 'videoLeaveWithKey' : 'videoLeavePending'))) return false;
        try { providerSave.pause(owner, editing, draft, operation, keyDraft, keyChanged); return true; }
        catch { window.alert(t('videoJournalUnavailable')); return false; }
      }, dirty || busy || pendingOperation);
      const refresh = React.useCallback(async (preserveError = false) => {
        const version = ++requestVersion.current;
        const control = new AbortController();
        const timer = setTimeout(() => control.abort(), 15000);
        setLoading(true);
        try {
          providerSave.check(owner);
          const next = await videoCatalog(control.signal); providerSave.check(owner);
          if (alive.current && version === requestVersion.current) setCatalog(next);
          return next;
        } catch {
          if (alive.current && version === requestVersion.current) {
            setCatalog(current => current && ({ ...current, providers: current.providers.map(profile => ({ ...profile, credential: null })) }));
            if (!preserveError) setError(t("videoLoadFailed"));
          }
          return null;
        } finally { clearTimeout(timer); if (alive.current && version === requestVersion.current) setLoading(false); }
      }, [t]);
      React.useEffect(() => {
        alive.current = true; void refresh();
        return () => { alive.current = false; };
      }, [refresh]);

      const post = async (payload) => {
        providerSave.check(owner);
        const response = await fetch(VIDEO_ROUTE, { method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
        providerSave.check(owner);
        const body = await response.json(); providerSave.check(owner);
        if (response.status === 409) throw new Error("conflict");
        if (!response.ok || !body.ok || typeof body.revision !== "string" || !Array.isArray(body.providers)) throw new Error("save");
        // A committed write supersedes every read started before its response.
        requestVersion.current += 1; setLoading(false);
        return body;
      };
      const remember = async (next, target = editing, fresh = false) => {
        setDraft(next);
        if (!invalidEndpoint(next.endpointId)) setEndpointError(false);
        try {
          const row = await providerSave.edit(owner, target, next, { operationId: operation?.operationId ?? null, fresh });
          if (alive.current) setOperation(row.operationId ? row : null);
        }
        catch { if (alive.current) setError(t("videoJournalUnavailable")); }
      };
      const beginEdit = (profile, discard = false) => {
        if (!discard && dirty && !window.confirm(t('providerLeaveDiscard'))) return;
        providerSave.clearPausedKey();
        setError(null); setFeedback(null); setKeyDraft(""); setKeyChanged(false); setEditorHidden(false); setRemoveArmed(null);
        setReplaceKey(false); setAdvancedOpen(Boolean(profile?.endpointId)); setEndpointError(invalidEndpoint(profile?.endpointId ?? ""));
        setEditing(profile?.id ?? "new");
        void remember(profileDraft(profile,catalog?.flashDefaults), profile?.id ?? "new", true);
      };
      React.useEffect(()=>{
        if (!catalog || loading || editing || restored?.invalid) return;
        const selected = catalog.providers.find(p=>p.id===reloadTarget)
          ?? catalog.providers.find(p=>p.id===catalog.defaultConfigId) ?? catalog.providers[0];
        beginEdit(selected, true);
      },[catalog,loading,editing,reloadTarget]);

      const save = async (event) => {
        event.preventDefault();
        if (locked.current || !catalog || !editing) return;
        const key = keyDraft.trim();
        if (replaceKey && !key) { setError(t('videoKeyRequired')); return; }
        if (invalidEndpoint(draft.endpointId)) { setEndpointError(true); setAdvancedOpen(true); }
        if (!draft.name.trim() || draft.name.length > 64 || !VIDEO_MODELS.includes(draft.model)
          || invalidEndpoint(draft.endpointId)
          || (key && (key.length < 16 || key.length > 4096 || /[\u0000-\u001f\u007f]/.test(key)))) {
          setError(t("videoInvalid")); return;
        }
        const current = catalog.providers.find(profile => profile.id === editing);
        const recovering = operation?.operationId && (operation.editing === editing || operation.pending?.configId === editing);
        if (editing !== "new" && (current?.readOnly || (!current && !recovering))) { setError(t('videoConflict')); return; }
        locked.current = true; requestVersion.current += 1; setLoading(false); setBusy(true); setError(null); setFeedback(null);
        const expected = new Set([operation?.operationId, operation?.previous?.operationId].filter(Boolean));
        try {
          const saved = await providerSave.save(owner, editing, draft, catalog.revision, key, (id, bindsCurrentKey) => {
            expected.add(id);
            // A fresh attempt binds this input before preparation, even if its reply is lost.
            // Restoring the previous attempt must not treat that previous Key as this input.
            if (alive.current && bindsCurrentKey !== undefined) setKeyChanged(!bindsCurrentKey && Boolean(key));
          },
            { operationId: operation?.operationId ?? null, keyChanged,
              onKeySubmitted: () => { if (alive.current) setKeyChanged(false); } });
          if (alive.current) {
            setOperation(saved); setKeyDraft(""); setKeyChanged(false); providerSave.clearPausedKey();
            setFeedback(t('videoSaved')); setReloadTarget(saved.pending.configId); setReplaceKey(false); setEditing(null); setEditorHidden(false); void refresh();
          }
        } catch (reason) {
          if (alive.current) {
            try {
              const row = providerSave.read(owner);
              if (row && expected.has(row.operationId)) {
                setOperation(row.operationId ? row : null);
                const editor = providerSave.editorOf(row); setEditing(editor.editing);
              }
            } catch {}
            setError(t(["videoOperationConflict","videoConflict","videoSecureUnavailable","videoWriteUnknown",
              "videoJournalUnavailable","videoKeyRequired","videoInvalid","memberUnavailable","videoRequestDenied",
              "videoPendingChanged","videoEndpointWrong"].includes(reason?.message) ? reason.message : "videoSaveUnknown"));
            void refresh(true);
          }
        } finally { locked.current = false; if (alive.current) setBusy(false); }
      };
      const cancelEdit = () => {
        try {
          providerSave.pause(owner, editing, draft, operation, keyDraft, keyChanged);
          setEditorHidden(true); setError(null); setFeedback(null);
        } catch { setError(t('videoJournalUnavailable')); }
      };
      const mutate = async (action, profile) => {
        if (locked.current || !catalog) return;
        if (action === "set-default" && profile.credential?.configured !== true) return;
        if (action === "remove" && (profile.readOnly || profile.id === catalog.defaultConfigId)) return;
        if (action === "remove" && removeArmed !== profile.id) { setRemoveArmed(profile.id); return; }
        locked.current = true; requestVersion.current += 1; setLoading(false); setBusy(true); setError(null); setFeedback(null);
        try {
          const next = await post({ action, id: profile.id, expectedRevision: catalog.revision });
          if (alive.current) { setCatalog(next); setRemoveArmed(null); setFeedback(t("videoSaved")); if (action==="remove") setEditing(null); }
        } catch (reason) {
          // The server may have committed even when its response was lost.
          // Reconcile using a read only; never repeat the mutation.
          const latest = await refresh();
          if (alive.current) {
            if (action === "set-default" && latest?.defaultConfigId === profile.id) setFeedback(t("videoSaved"));
            else setError(t(reason?.message === "conflict" ? "videoConflict" : "videoSaveFailed"));
          }
        } finally { locked.current = false; if (alive.current) setBusy(false); }
      };
      const input = (label, key, props = {}) => h("label", { className: "bs-field" },
        h("span", { className: "bs-label" }, t(label)),
        h("input", { className: "bs-input", value: draft[key], disabled: busy, ...props,
          onChange: event => void remember({ ...draft, [key]: event.target.value }) }));
      const hasKey=currentProvider?.credential?.configured===true;
      const newKey=Boolean(keyDraft.trim());
      const credentialState = newKey ? "keyPendingSave" : replaceKey ? "keyReplacing" : hasKey ? "keyConfigured"
        : currentProvider && currentProvider.credential==null ? "statusError" : "keyNotConfigured";
      const knownEndpointModel = !replaceKey && !newKey && currentProvider?.endpointId && draft.endpointId.trim()===currentProvider.endpointId
        ? currentProvider.endpointModel : null;
      const wrongEndpointModel = knownEndpointModel && knownEndpointModel!==draft.model;
      const proof = !wrongEndpointModel && hasKey && !replaceKey && !newKey && (draft.endpointId.trim() || null) === currentProvider.endpointId
        && currentProvider.verification?.filter(v=>v.connectionMatched===true && v.modelId===draft.model &&
          v.endpointId===currentProvider.endpointId && v.credentialRef===currentProvider.credentialRef)
          .sort((a,b)=>b.verifiedAt-a.verifiedAt || Number(b.status==="failed")-Number(a.status==="failed"))[0]?.status==="passed";
      const verificationState = proof ? "keyVerified" : !hasKey&&!newKey&&!currentProvider ? "keyUnverified" : "keyNeedsVerify";
      const availableModels=VIDEO_MODELS.filter(model=>catalog?.availableModels?.includes(model) ?? true);
      const preset=draft.flashPreset ?? catalog?.flashDefaults;
      const actionsLocked=busy || pendingOperation || currentProvider?.readOnly;
      return h("section", { className:"bs-character-page bs-section bs-video-providers", "aria-label":t("videoTitle") },
        h("div",{className:"bs-section-head"},h("h3",{className:"bs-section-title"},t("videoTitle")),
          h("div",{className:"bs-actions-right"},
            h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:busy||loading,onClick:()=>void refresh()},t("videoRefresh")),
            h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:busy||loading||pendingOperation,onClick:()=>beginEdit(null)},t("videoAdd")))),
        loading && !catalog ? h("p",{role:"status"},t("loading")) : null,
        error ? h("p",{className:"bs-page-error",role:"alert"},error) : null,
        feedback ? h("p",{role:"status"},feedback) : null,
        catalog && h("div",{className:"bs-section-head bs-provider-heading"},
          h("h4",null,t(editing==="new"?"profileNew":dirty?"profileDraft":"profileSaved")),
          dirty && h("small",null,t("profileUnsaved")),
          (catalog.providers.length>1 || editing==="new" && catalog.providers.length>0) &&
          h("select",{className:"bs-input",value:editing ?? "",disabled:busy||pendingOperation,"aria-label":t("profileSwitch"),
            onChange:e=>{const p=catalog.providers.find(x=>x.id===e.target.value);if(p)beginEdit(p);}},
            editing==="new"&&h("option",{value:"new"},t("profileNew")),
            catalog.providers.map(p=>h("option",{key:p.id,value:p.id},p.name+(p.id===catalog.defaultConfigId?" · "+t("videoDefault"):"")))),
          currentProvider && editing!=="new" && h("button",{className:"bs-button bs-button-secondary",type:"button",
            disabled:actionsLocked||dirty||!hasKey||editing===catalog.defaultConfigId,
            onClick:()=>void mutate("set-default",currentProvider)},
            t(editing===catalog.defaultConfigId?"profileDefault":"videoSetDefault"))),
        editing && !editorHidden ? h("form",{className:"bs-section bs-provider-editor",onSubmit:save,"aria-label":t("videoEdit")},
          h("div",{className:"bs-role-scroll bs-provider-fields"},
            h("div",{className:"bs-form-row"},input("videoName","name",{required:true,maxLength:64}),
              h("label",{className:"bs-field"},h("span",{className:"bs-label"},t("videoProvider")),h("input",{className:"bs-input",readOnly:true,value:t("videoArk")}))),
            h("fieldset",{className:"bs-model-field"},h("legend",null,t("videoModel")),
              h("div",{className:"bs-model-options"},availableModels.map(model=>h("label",{className:"bs-model-choice",key:model},
                h("span",null,model===FLASH_MODEL && h("small",null,t("videoDefault")),
                  h("input",{type:"radio",name:"video-provider-model","aria-label":videoModelLabel(model),value:model,checked:draft.model===model,disabled:busy,
                    onChange:()=>void remember({...draft,model})})),h("strong",null,videoModelLabel(model)),
                h("small",null,t(["flashDesc","standardDesc","classicDesc"][VIDEO_MODELS.indexOf(model)])))))),
            draft.model===FLASH_MODEL && preset && h(FlashControls,{preset,disabled:busy,t,change:flashPreset=>void remember({...draft,flashPreset})}),
            h("div",{className:"bs-key-heading"},h("strong",null,t("videoKey")),h("span",{role:"status","aria-live":"polite"},
              t(credentialState)," · ",t(verificationState))),
            wrongEndpointModel && h("p",{role:"alert",className:"bs-page-error"},t("videoEndpointWrong")," ",videoModelLabel(knownEndpointModel)),
            currentProvider && h(ProviderImpact,{profile:currentProvider,revision:catalog.revision,busy:busy||loading,openSection,t}),
            hasKey && !replaceKey && !newKey
              ? h("div", {className:"bs-key-line"},h("span",null,t("keyRetained")),
                  h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:busy,onClick:()=>setReplaceKey(true)},t("keyReplace")))
              : h("div",{className:"bs-key-line"},h("input",{className:"bs-input",type:"password","aria-label":t("videoKey"),
                  value:keyDraft,autoComplete:"new-password",spellCheck:false,disabled:busy,
                  onChange:e=>{setKeyDraft(e.target.value);setKeyChanged(true);}}),
                hasKey && h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:busy,
                  onClick:()=>{setKeyDraft("");setKeyChanged(false);setReplaceKey(false);providerSave.clearPausedKey();}},t("keyKeep"))),
            h("p",{className:"bs-section-copy"},t("videoSecureHint")),
            h("details",{className:"bs-provider-advanced",open:advancedOpen,onToggle:e=>setAdvancedOpen(e.currentTarget.open)},
              h("summary",null,t("videoAdvanced"),h("span",{className:"bs-provider-endpoint-summary"},draft.endpointId.trim() || t("videoEndpoint"))),
              input("videoEndpoint","endpointId",{placeholder:"ep-...",maxLength:103,"aria-invalid":endpointError||undefined}),
              h("p",null,draft.endpointId.trim()?t("endpointCheck")+" "+videoModelLabel(draft.model):t("endpointUses")+" "+draft.model),
              endpointError && h("p",{role:"alert"},t("videoEndpointInvalid")),
              currentProvider && h("div",{className:"bs-actions-right"},
                h("button",{className:"bs-button bs-button-danger",type:"button",disabled:actionsLocked||editing===catalog.defaultConfigId,onClick:()=>void mutate("remove",currentProvider)},t(removeArmed===editing?"videoConfirmRemove":"videoRemove")))),
            operation && h("p",{role:"status"},operationText(operation))),
          h("div",{className:"bs-fixed-actions"},h("span",{className:"bs-provider-save-note"},t("videoNoGeneration")),
            h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:busy||!dirty&&!pendingOperation,onClick:cancelEdit},t("cancel")),
            h("button",{type:"submit",className:"bs-button bs-button-primary",disabled:busy||!dirty&&!pendingOperation},t("videoSave"))))
          : editorHidden && h("div",{className:"bs-fixed-actions"},
              h("button",{type:"button",className:"bs-button bs-button-primary",onClick:()=>setEditorHidden(false)},t("draftContinue")),
              h("button",{type:"button",className:"bs-button bs-button-secondary",disabled:pendingOperation,
                onClick:()=>beginEdit(currentProvider??catalog.providers.find(p=>p.id===catalog.defaultConfigId)??catalog.providers[0],true)},t("draftDiscard"))));

    }


    const zh = {
      shorterDurations:"查看更短时长",longerDurations:"查看更长时长",keyConfigured:"已配置",keyNotConfigured:"未配置",videoEndpointWrong:"接入点绑定的型号与当前选择不符。请修改型号或接入点。",
      profileNew: "新建配置",
      profileDraft: "配置草稿",
      profileSaved: "已保存配置",
      profileUnsaved: "未保存",
      profileSwitch: "切换配置",
      profileDefault: "默认配置",
      keyRetained: "沿用已保存凭据",
      keyReplace: "更换凭据",
      keyKeep: "沿用原凭据",
      keyVerified: "已验证",
      keyUnverified: "未验证",
      keyNeedsVerify: "待验证",
      keyPendingSave: "待保存",
      keyReplacing: "待更换",
      endpointCheck: "请核对接入点绑定的型号为",
      endpointUses: "留空时使用模型 ID",
      draftContinue: "继续编辑",
      draftDiscard: "放弃草稿",
      flashDesc: "最高 720P · 4–30 秒",
      standardDesc: "标准版 · 4–30 秒",
      classicDesc: "标准版 · 4–15 秒",
      presetAdaptive: "智能",
      presetFixed: "按秒数",
      presetAuto: "智能时长",
      presetOn: "开",
      presetOff: "关",
      presetTitle: "视频生成默认设置",
      presetSec: "秒",
      presetVoiced: "有声",
      presetSilent: "无声",
      presetItems: "条",
      presetRatio: "视频比例",
      presetResolution: "分辨率",
      presetFormat: "视频格式",
      presetDuration: "视频时长",
      presetAudio: "输出声音",
      presetCount: "生成数量",
      returnWorkspace: "返回工作区", providerLeaveDiscard: "当前视频模型有未保存编辑，确定继续？", roleLeaveBusy: "当前角色操作尚未完成，请处理原操作后再离开。",
      videoOperationConflict: "编辑已在其他页面更改，请重新打开。",
      videoActivatedParameters: "配置已保存。",
      videoParametersPrepared: "保存尚未完成，编辑已保留。",
      videoJournalUnavailable: "无法保留编辑，请稍后再保存。",
      videoSecureUnavailable: "密钥暂时无法保存，输入已保留。",
      videoWriteUnknown: "上次保存尚未确认，输入已保留。",
      videoSaveUnknown: "保存尚未确认，输入已保留。请稍后保存。",
      videoPrepareUnknown: "保存尚未确认，输入已保留。请稍后保存。",
      videoPrepared: "保存尚未完成，输入已保留。",
      videoOriginalAbsent: "上次保存尚未完成，可以继续编辑。",
      videoPendingChanged: "上次保存尚未完成，修改已保留。请稍后保存。",
      videoOriginalUnconfirmed: "上次保存尚未确认，仍可继续编辑。",
      videoContinueOriginal: "保存",
      videoRequestDenied: "保存失败，请稍后重试。",
      videoOperationBusy: "正在保存，请稍候。",
      videoPauseEdit: "取消",
      videoLeavePending: "离开此页面？未保存的编辑会保留。",
      videoLeaveWithKey: "暂时离开？编辑和密钥会保留在本次登录的应用内存中。关闭应用、刷新或切换账户后需重新填写未保存密钥。",
      videoCredentialSaved: "保存尚未完成。",
      videoActivated: "配置已保存。",
      videoKeyRequired: "请填写 API Key。",
      videoActivateOriginal: "保存",
      videoQueryOperation: "保存",
      videoResumeOperation: "编辑",
      videoUnverified: "模型未验证；配置或凭据已保存不代表可调用。",
      videoTitle: "视频模型设置",
      videoRefresh: "刷新配置",
      videoDescription: "使用你自己的方舟账户生成视频，费用由视频提供商向你收取。保存配置不会生成视频。",
      videoAdd: "新建配置",
      videoArk: "方舟",
      roleChangeVideoModel: "更改视频模型",
      roleVideoDefaultMissing: "可先保存角色；生成前请在视频模型页设置默认方舟配置。",
      videoProvider: "提供商",
      videoName: "配置名称",
      videoModel: "模型",
      videoEndpoint: "推理接入点 ID（可选）",
      videoKey: "API Key",
      videoKeyHint: "新配置必填；已有配置留空保留原凭据。",
      videoSecureHint: "密钥保存在系统安全存储。",
      videoNoGeneration: "保存不验证模型、不生成视频",
      videoAdvanced: "高级设置",
      videoEndpointInvalid: "接入点 ID 格式不正确，请填写 ep- 开头的有效 ID，或留空。",
      videoEdit: "编辑",
      videoSave: "保存",
      videoSaved: "配置已保存",
      videoDefault: "默认配置",
      videoSetDefault: "设为默认配置",
      videoRemove: "移除配置",
      videoConfirmRemove: "确认移除配置",
      videoLegacyReadonly: "旧配置，只读",
      videoLegacyModel: "沿用原任务模型",
      videoLoadFailed: "暂时无法读取视频配置，请重新加载。",
      videoSaveFailed: "视频配置保存结果未确认，已尝试重新读取。请核对列表；状态未知时不要重复提交。",
      videoConflict: "配置已变化，输入已保留。请稍后保存。",
      videoKeyFailed: "配置已保存，但密钥保存结果未确认。请核对刷新后的凭据状态；状态未知时不要重复提交。",
      videoInvalid: "请检查配置名称、模型、接入点和密钥格式。",
      videoAssetProvider: "方舟资产所属配置",
      videoAssetHint: "选择创建这些形象和声音资产的配置。更换配置或密钥后，需明确重填或清空原绑定；素材不会自动迁移。",
      videoRebindRequired: "原形象或声音仍属于旧凭据。请明确重填或清空原绑定后再保存；未保存内容已保留。",
      videoOldBinding: "原凭据绑定（需重新绑定才能使用新密钥）",
      videoMissingProvider: "原配置当前不可用，请核对资产所属账户。",
      nav: "短剧角色",
      title: "短剧角色",
      videoModels: "视频模型",
      videoModelsUnavailable: "视频模型配置暂未接入此候选。角色草稿已保留；本页不会读取或写入旧模型凭据。",
      generationPlan: "生成方案", characterLibrary: "角色库", storyboard: "台词与分镜",
      openModels: "前往模型配置",
      memberUnavailable: "请登录后查看当前会员的短剧角色。",
      filled: "已填写", notFilled: "资料待补齐", localCheckPending: "本地配置待核验", inspectRole: "检查本地配置", inspectRoleBusy: "正在检查本地配置", inspectRoleFailed: "本地检查不可用，请稍后重新检查。", callUnverified: "实际调用未验证",
      keyChanged: "方舟配置已更换凭据，原角色资产需重新核验；已开始任务保留原方案。",
      readinessLevels: "角色就绪状态",
      intro: "集中管理角色资产。角色绑定不会自动触发生成、付费或发布。",
      arkTitle: "方舟生成配置",
      arkDescription: "方舟 API Key 仅保存到本机安全凭据库；保存后不回显。",
      configured: "安全凭据库已配置",
      notConfigured: "尚未配置",
      envManaged: "由环境变量提供 · 只读",
      keyPlaceholder: "输入新的方舟 API Key",
      keySavedPlaceholder: "已安全保存；输入新 Key 可替换",
      saveKey: "保存密钥",
      replaceKey: "替换密钥",
      clearKey: "清除",
      confirmClear: "确认清除",
      rolesTitle: "角色库",
      rolesDescription: "为每个角色绑定参考图、方舟真人视频形象、方舟真人视频声音与豆包真人配音声音资产。",
      createRole: "创建角色",
      emptyTitle: "还没有角色",
      emptyDescription: "创建第一个角色，上传参考图，并按需绑定真人视频或纯声音资产。",
      selectHint: "从左侧选择角色，或创建一个新角色。",
      newRole: "新角色",
      draft: "草稿",
      ready: "资产资料已填写",
      incomplete: "资料待补齐",
      bound: "已绑定",
      unbound: "未绑定",
      name: "角色名称",
      namePlaceholder: "例如：大陈",
      description: "角色简介",
      descriptionPlaceholder: "填写角色身份、表达风格或使用场景",
      referenceImage: "角色参考图",
      referenceEmpty: "尚未上传参考图",
      referenceEmptyHint: "支持 PNG、JPEG、WebP，单张不超过 10 MB。",
      uploadReference: "上传参考图",
      replaceReference: "替换参考图",
      removeReference: "删除参考图",
      confirmRemoveReference: "确认删除参考图",
      saveBeforeUpload: "请先保存角色资料，再上传参考图。",
      saveChangesBeforeUpload: "请先保存当前修改，再上传或替换参考图。",
      referenceUploaded: "角色参考图已保存。",
      referenceRemoved: "角色参考图已删除。",
      referenceInvalid: "请选择 PNG、JPEG 或 WebP 图片。",
      referenceTooLarge: "参考图不能超过 10 MB。",
      referencePickExpired: "选图状态已变化，请重新选择参考图。",
      uploadingReference: "正在上传…",
      personId: "方舟真人视频形象ID",
      voiceId: "方舟真人视频声音ID",
      doubaoVoiceId: "豆包真人配音声音ID",
      assetNewPlaceholder: "填写新的资产 ID",
      assetSavedPlaceholder: "已安全绑定；输入新 ID 可替换",
      clearBinding: "清除绑定",
      undoClear: "撤销清除",
      saveRole: "保存角色",
      deleteRole: "删除角色",
      confirmDelete: "确认删除",
      cancel: "取消",
      reload: "重新加载",
      reloadUnsaved: "重新加载会放弃当前未保存的修改，并获取最新配置。",
      confirmDiscard: "放弃修改并继续",
      saving: "正在保存…",
      loading: "正在加载角色配置…",
      loadError: "角色配置加载失败",
      keySaved: "方舟 API Key 已安全保存。",
      keyCleared: "方舟 API Key 已清除。",
      roleSaved: "角色已保存。",
      roleDeleted: "角色已删除。",
      keyRequired: "请输入方舟 API Key。",
      keyInvalid: "API Key 长度或格式无效。",
      readiness: "至少完成一种能力绑定：方舟真人视频形象 + 方舟真人视频声音，或豆包真人配音声音。",
      unsaved: "当前角色有未保存修改，确定离开吗？",
      conflict: "配置已在其他窗口更新。草稿仍保留；点击“重新加载”可获取最新配置。",
      credentialUnavailable: "凭据服务不可写",
      statusError: "无法读取凭据状态"
    };

    const en = {
      shorterDurations:"Shorter durations",longerDurations:"Longer durations",keyConfigured:"Configured",keyNotConfigured:"Not configured",videoEndpointWrong:"This endpoint is bound to a different model. Update the model or endpoint.",
      profileNew: "New configuration",
      profileDraft: "Configuration draft",
      profileSaved: "Saved configuration",
      profileUnsaved: "Unsaved",
      profileSwitch: "Switch configuration",
      profileDefault: "Default configuration",
      keyRetained: "Use saved credential",
      keyReplace: "Replace credential",
      keyKeep: "Keep saved credential",
      keyVerified: "Verified",
      keyUnverified: "Unverified",
      keyNeedsVerify: "Pending verification",
      keyPendingSave: "Pending save",
      keyReplacing: "Pending replacement",
      endpointCheck: "Check the endpoint is bound to",
      endpointUses: "Default model ID",
      draftContinue: "Continue editing",
      draftDiscard: "Discard draft",
      flashDesc: "Up to 720p · 4–30 s",
      standardDesc: "Standard · 4–30 s",
      classicDesc: "Standard · 4–15 s",
      presetAdaptive: "Adaptive",
      presetFixed: "Fixed",
      presetAuto: "Auto duration",
      presetOn: "On",
      presetOff: "Off",
      presetTitle: "Video generation defaults",
      presetSec: " s",
      presetVoiced: "Audio",
      presetSilent: "Silent",
      presetItems: " items",
      presetRatio: "Aspect ratio",
      presetResolution: "Resolution",
      presetFormat: "Video format",
      presetDuration: "Duration",
      presetAudio: "Output audio",
      presetCount: "Count",
      ...zh,
      returnWorkspace: "Back to workspace", providerLeaveDiscard: "This video model has unsaved edits. Continue?", roleLeaveBusy: "The current role operation is unfinished. Resolve the original operation before leaving.",
      videoOperationConflict: "Edits changed in another page. Reopen this page.",
      videoActivatedParameters: "Parameters activated with the existing credential reference. This save did not write or verify a key; the model is unverified.",
      videoParametersPrepared: "Parameters prepared; activation is unconfirmed. This save did not write or verify a key.",
      videoRebindRequired: "Existing image or voice assets belong to the previous credential. Explicitly replace or clear each binding before saving. Your draft is preserved.",
      videoOldBinding: "Previous credential binding (rebind to use the new key)",
      videoJournalUnavailable: "Your edits could not be retained. Try saving later.",
      videoSecureUnavailable: "The key could not be saved. Your input is retained.",
      videoWriteUnknown: "The previous save is unconfirmed. Your input is retained.",
      videoSaveUnknown: "Saving is unconfirmed. Your input is retained; try saving later.",
      videoPrepareUnknown: "Saving is unconfirmed. Your input is retained; try saving later.",
      videoPrepared: "Saving is unfinished. Your input is retained.",
      videoOriginalAbsent: "The previous save is unfinished. You can keep editing.",
      videoPendingChanged: "The previous save is unfinished. Your edits are retained; try saving later.",
      videoOriginalUnconfirmed: "The previous save is unconfirmed. You can keep editing.",
      videoContinueOriginal: "Continue original save",
      videoRequestDenied: "Saving failed. Please try again later.",
      videoOperationBusy: "Saving. Please wait.",
      videoPauseEdit: "Hide editor for now",
      videoLeavePending: "Leave this page? Your unsaved edits will be retained.",
      videoLeaveWithKey: "Leave for now? Edits and the key stay in this login's app memory. Unsaved keys must be entered again after closing, refreshing, or switching accounts.",
      videoCredentialSaved: "Credential confirmed; activation unconfirmed. Model not verified.",
      videoActivated: "Configuration active and credential confirmed. Model not verified.",
      videoKeyRequired: "Enter an API key.",
      videoActivateOriginal: "Activate original configuration (no key rewrite)",
      videoQueryOperation: "Query original save",
      videoResumeOperation: "Resume original save",
      videoUnverified: "Model not verified. Saved configuration or credentials do not prove availability.",
      videoTitle: "Video generation models",
      videoRefresh: "Refresh configuration",
      videoDescription: "Generate videos with your own Ark account and pay the video provider directly. Saving does not generate a video.",
      videoAdd: "New configuration",
      videoArk: "Volcengine Ark",
      roleChangeVideoModel: "Change video model",
      roleVideoDefaultMissing: "Save the character first; choose a default Ark configuration before generating.",
      videoProvider: "Provider",
      videoName: "Configuration name",
      videoModel: "Model",
      videoEndpoint: "Endpoint ID (optional)",
      videoKey: "API Key",
      videoKeyHint: "Required for a new configuration. Leave blank to retain an existing credential.",
      videoSecureHint: "Keys are saved in OS secure storage.",
      videoNoGeneration: "Saving does not verify a model or generate video",
      videoAdvanced: "Advanced settings",
      videoEndpointInvalid: "Enter a valid endpoint ID starting with ep-, or leave it blank.",
      videoEdit: "Edit",
      videoSave: "Save",
      videoSaved: "Configuration saved",
      videoDefault: "Default",
      videoSetDefault: "Set as default",
      videoRemove: "Remove configuration",
      videoConfirmRemove: "Confirm removal",
      videoLegacyReadonly: "Legacy configuration, read-only",
      videoLegacyModel: "Original task model",
      videoLoadFailed: "Video configurations could not be loaded. Reload to try again.",
      videoSaveFailed: "The save response was not confirmed. A read was requested. Review the list; do not resubmit while the status is unknown.",
      videoConflict: "Configuration changed. Your input is retained; try saving later.",
      videoKeyFailed: "Configuration saved, but the key save result is unconfirmed. Check the refreshed status; do not resubmit while the status is unknown.",
      videoInvalid: "Check the name, model, endpoint and key format.",
      videoAssetProvider: "Ark asset configuration",
      videoAssetHint: "Select the configuration that created these assets. After changing the configuration or key, explicitly replace or clear the previous bindings. Assets are not migrated.",
      videoMissingProvider: "The original configuration is unavailable. Check the assets' account.",
      ready: "Asset fields filled",
      nav: "Drama characters",
      title: "Drama characters",
      videoModels: "Video models",
      videoModelsUnavailable: "Video model settings are not connected in this candidate. Your character draft is retained. This page does not read or write legacy model credentials.",
      generationPlan: "Generation plan", characterLibrary: "Characters", storyboard: "Dialogue and storyboard",
      openModels: "Open model settings",
      memberUnavailable: "Sign in to view this member's drama characters.",
      filled: "Filled in", notFilled: "Details incomplete", localCheckPending: "Local configuration not checked", inspectRole: "Check local configuration", inspectRoleBusy: "Checking local configuration", inspectRoleFailed: "Local check unavailable. Check again later.", callUnverified: "Real call unverified",
      keyChanged: "The Ark credential has changed. Recheck the original assets; started tasks retain their original plan.",
      readinessLevels: "Character readiness",
      intro: "Manage reusable character assets. Bindings never trigger generation, billing, or publishing.",
      arkTitle: "Ark generation",
      rolesTitle: "Character catalog",
      createRole: "Create character",
      saveRole: "Save character",
      cancel: "Cancel"
    };

    Object.assign(zh, {"publicImageMissing": "官方原图暂缺", "publicDurationUnknown": "时长未知", "publicDiscard": "放弃尚未保存的角色草稿？", "publicDefault": "使用默认方舟配置", "publicNoDefault": "默认方舟配置缺失或不可用，请在本页选择或前往模型设置。", "publicConfigError": "暂时无法读取配置，已保留草稿。", "publicChooseConfig": "选择已有配置", "publicBindingChanged": "配置或凭据已变化，草稿仍保留原绑定。请核对配置后明确重新选择素材。", "publicSteps": "创建角色步骤", "publicAvatar": "选择人像", "publicVoice": "选择声音", "publicInfo": "填写角色信息", "publicAvatarSearch": "输入人物外观与风格特征，查找符合条件的虚拟形象", "publicVoiceSearch": "搜索声音名称或风格，如：自然、温柔、磁性", "publicFilter_gender": "性别", "publicFilter_age": "年龄", "publicFilter_nationality": "国籍", "publicAll": "全部", "publicClearFilters": "清除筛选", "publicSearchBoundary": "按官方名称和标签进行关键词检索；筛选值来自已加载的官方元数据，不推断外貌。", "publicMultipleImages": "可选图片数", "publicPause": "停止试听", "publicListen": "试听", "publicSelected": "已选择", "publicSelect": "选择", "publicAudioError": "试听暂不可用，请重新尝试。", "publicUnavailable": "公共素材目录尚未接通，暂不能浏览全部素材。已保留角色草稿。", "publicLoadFailed": "素材读取失败，已保留当前选择和已加载项目。", "publicRetry": "重试读取", "publicEmpty": "没有符合条件的公共素材。", "publicMore": "向下滚动加载更多", "publicReferenceOnly": "参考音频试听，不是根据台词生成的配音。", "publicTags": "性格与表达", "publicTagsHint": "输入一个自定义标签", "publicTagsInvalid": "最多8个不同的非空标签，每项不超过24个字符。", "publicNotes": "使用备注", "publicBeforeSave": "保存前确认", "publicSaveOnly": "保存仅写入本地角色配置，不上传素材，不发起生成。", "publicSaveUnknown": "保存结果未知，草稿和原操作已保留。请只核对原操作，不重复保存。", "publicReadOperation": "核对原保存结果", "publicSavedChanged": "原保存已确认，但角色后来已变化或被删除；未重新创建。", "publicSaveRejected": "保存未通过校验，草稿已保留。请核对配置和所选素材。", "publicNoneSelected": "尚未选择", "publicPrevious": "上一步", "publicNextVoice": "下一步：选择声音", "publicNextInfo": "下一步：填写信息"});
    Object.assign(en, {"publicImageMissing": "Official image unavailable", "publicDurationUnknown": "Duration unknown", "publicDiscard": "Discard this unsaved character draft?", "publicDefault": "Using the default Ark configuration", "publicNoDefault": "The default Ark configuration is unavailable. Choose here or open model settings.", "publicConfigError": "Configuration could not be read. Your draft is retained.", "publicChooseConfig": "Choose an existing configuration", "publicBindingChanged": "Configuration or credentials changed. The draft retains its original binding. Check configuration and explicitly reselect assets.", "publicSteps": "Create character steps", "publicAvatar": "Select portrait", "publicVoice": "Select voice", "publicInfo": "Enter character details", "publicAvatarSearch": "Enter appearance and style keywords to find virtual portraits", "publicVoiceSearch": "Search voice names or styles", "publicFilter_gender": "Gender", "publicFilter_age": "Age", "publicFilter_nationality": "Nationality", "publicAll": "All", "publicClearFilters": "Clear filters", "publicSearchBoundary": "Keyword search of official names and tags. Filters use loaded official metadata; appearance is not inferred.", "publicMultipleImages": "Available images", "publicPause": "Stop preview", "publicListen": "Listen", "publicSelected": "Selected", "publicSelect": "Select", "publicAudioError": "Audio preview unavailable. Try again.", "publicUnavailable": "The public asset catalogue is not connected. Your character draft is retained.", "publicLoadFailed": "Could not load assets. Selection and loaded items are retained.", "publicRetry": "Retry read", "publicEmpty": "No matching public assets.", "publicMore": "Scroll down to load more", "publicReferenceOnly": "Reference audio only, not synthesized dialogue.", "publicTags": "Personality and expression", "publicTagsHint": "Enter one custom tag", "publicTagsInvalid": "Use up to 8 distinct tags, each at most 24 characters.", "publicNotes": "Usage notes", "publicBeforeSave": "Review before saving", "publicSaveOnly": "Saving only writes the local character configuration. No upload or generation is started.", "publicSaveUnknown": "Save result unknown. Draft and original operation retained. Check the original operation without resubmitting.", "publicReadOperation": "Check original save", "publicSavedChanged": "The original save is confirmed, but the character has since changed or been removed. It was not recreated.", "publicSaveRejected": "Save validation failed. Draft retained. Check configuration and selected assets.", "publicNoneSelected": "Nothing selected", "publicPrevious": "Previous", "publicNextVoice": "Next: select voice", "publicNextInfo": "Next: character details"});

    Object.assign(zh, { publicRebind: "明确更换草稿配置", publicRebindConfirm: "更换配置将清除本次已选人像和声音，保留文字草稿。继续？", publicLocalReady: "本地配置完整", publicLocalBlocked: "本地配置待核验" });
    Object.assign(en, { publicRebind: "Change draft configuration", publicRebindConfirm: "Changing configuration clears the selected portrait and voice, keeping your text draft. Continue?", publicLocalReady: "Local configuration complete", publicLocalBlocked: "Local configuration needs verification" });
    Object.assign(zh, { publicRefreshConfig: "重新核对配置", publicLoaded: "已加载", publicCoverageComplete: "目录范围已完整核验", publicCoveragePartial: "目录覆盖尚未完整核验" });
    Object.assign(en, { publicRefreshConfig: "Refresh configuration", publicLoaded: "Loaded", publicCoverageComplete: "Catalogue scope verified complete", publicCoveragePartial: "Catalogue coverage not yet verified complete" });
    Object.assign(zh, { publicRebindExisting: "核对并重新绑定当前配置", publicChooseTag: "选择标签（可多选）", publicCustomTag: "自定义标签", publicAddTag: "添加标签", publicRemoveTag: "移除标签", publicTagPending: "请先添加此标签，或清空输入。", publicTagNatural: "自然", publicTagFriendly: "亲切", publicTagClear: "清晰" });
    Object.assign(en, { publicRebindExisting: "Check and rebind current configuration", publicChooseTag: "Choose tags", publicCustomTag: "Custom tag", publicAddTag: "Add tag", publicRemoveTag: "Remove tag", publicTagPending: "Add this tag first, or clear the input.", publicTagNatural: "Natural", publicTagFriendly: "Friendly", publicTagClear: "Clear" });
    Object.assign(zh, { roleSearch: '搜索角色名称或简介', roleNoMatch: '没有匹配的角色，当前草稿仍保留', roleAdvanced: '高级绑定设置', roleAI: 'AI 修改角色', roleAIUnavailable: '角色专属 AI 修改入口暂不可用，可直接编辑并保存当前角色。', roleImageMissing: '角色图片暂不可用' });
    Object.assign(en, { roleSearch: 'Search character name or introduction', roleNoMatch: 'No matching characters; the current draft is retained', roleAdvanced: 'Advanced bindings', roleAI: 'Edit character with AI', roleAIUnavailable: 'Character-specific AI editing is unavailable. Edit and save this character directly.', roleImageMissing: 'Character image unavailable', description: 'Character introduction', rolesTitle: 'Character library' });
    Object.assign(zh, { roleSearch: "搜索角色名称或备注", roleAllStatus: "全部状态", roleStatus_ready: "本地配置可用", roleStatus_incomplete: "本地配置待补全", roleStatus_unknown: "配置状态未知", roleCategory_all: "全部角色", roleCategory_public: "公共虚拟角色", roleCategory_real: "真人角色", roleCategory_unknown: "类别未标识", roleSelect: "选择角色", roleEdit: "编辑角色", roleDetails: "角色详情", roleReturn: "返回角色库", roleAddReal: "添加真人角色", roleRealUnavailable: "真人创建接口尚未接入，暂不可添加。未标识类别的角色仍可在全部角色中查看。", roleNoResults: "没有符合条件的角色", rolePickVisible: "请选择当前列表中的角色", roleNoImage: "暂无角色图片", roleLocalReference: "本地参考图", roleHasReference: "已保存参考图", roleProvider: "方舟配置", roleProviderUnknown: "配置待核对", roleSelectionExpired: "所选角色已失效，请返回角色库重新选择。", roleSavedBoundary: "保存角色不会自动生成视频。本地配置状态不代表实际调用已验证。" });
    Object.assign(en, { roleSearch: "Search character names or notes", roleAllStatus: "All statuses", roleStatus_ready: "Local configuration available", roleStatus_incomplete: "Local configuration incomplete", roleStatus_unknown: "Configuration status unknown", roleCategory_all: "All characters", roleCategory_public: "Public virtual characters", roleCategory_real: "Real-person characters", roleCategory_unknown: "Category not identified", roleSelect: "Select character", roleEdit: "Edit character", roleDetails: "Character details", roleReturn: "Back to character library", roleAddReal: "Add real-person character", roleRealUnavailable: "Real-person creation is not connected. Characters without a category remain under All characters.", roleNoResults: "No matching characters", rolePickVisible: "Select a character from the current list", roleNoImage: "No character image", roleLocalReference: "Local reference image", roleHasReference: "Reference image saved", roleProvider: "Ark configuration", roleProviderUnknown: "Configuration needs checking", roleSelectionExpired: "This character is no longer available. Return to the library and select another.", roleSavedBoundary: "Saving a character does not generate video. Local configuration status does not verify actual calls." });
    Object.assign(zh, { roleLocalState: "本地配置", roleActualCall: "实际调用", rolePortraitAsset: "人像素材", roleVideoVoice: "视频参考声音", roleRecheckHint: "更换方舟配置或 Key 后，关联角色需重新核验。" });
    Object.assign(en, { roleLocalState: "Local configuration", roleActualCall: "Actual calls", rolePortraitAsset: "Portrait asset", roleVideoVoice: "Video reference voice", roleRecheckHint: "Recheck associated characters after changing the Ark configuration or Key." });
    Object.assign(zh, { roleCardType_public: "公共角色", roleCardType_unknown: "未分类" });
    Object.assign(en, { roleCardType_public: "Public", roleCardType_unknown: "Unclassified" });
    Object.assign(zh, { roleDefaultModel: "默认方舟模型", roleAssetId: "Asset ID", roleNotProvided: "未提供", roleDefaultUnavailable: "默认方舟配置缺失或不可用。", roleOpenModels: "前往视频模型",
      roleAppearanceAndVoice: "形象与声音", roleViewPortrait: "查看", roleClosePreview: "关闭预览", roleVoicePreviewUnavailable: "未提供可试听的参考音频",
      roleInformation: "角色信息", roleInformationHint: "简介、性格与备注", roleMaterialInformation: "素材信息", roleMaterialInformationHint: "来源与使用状态",
      roleBuiltinExecutionUnavailable: "内置素材暂未接入生成，仍可查看和试听。", roleAssetsIncomplete: "形象或声音素材信息不完整。", roleProviderUnchecked: "素材所属配置尚未核对。" });
    Object.assign(en, { roleDefaultModel: "Default Ark model", roleAssetId: "Asset ID", roleNotProvided: "Not provided", roleDefaultUnavailable: "The default Ark configuration is missing or unavailable.", roleOpenModels: "Open video models",
      roleAppearanceAndVoice: "Appearance and voice", roleViewPortrait: "View", roleClosePreview: "Close preview", roleVoicePreviewUnavailable: "No reference audio preview provided",
      roleInformation: "Character information", roleInformationHint: "Introduction, traits and notes", roleMaterialInformation: "Asset information", roleMaterialInformationHint: "Source and usage status",
      roleBuiltinExecutionUnavailable: "Built-in assets are not connected to generation yet. Viewing and listening remain available.", roleAssetsIncomplete: "Portrait or voice asset information is incomplete.", roleProviderUnchecked: "The asset configuration has not been checked." });
    Object.assign(zh, { localResources: "本地资源", resourceBoundary: "管理本地目录与缓存。此处不上传素材、不发起生成。", resourceMethodMissing: "该操作接口尚未接通。",
      resourceReadFailed: "资源读取失败", resourceRoot: "资源目录", resourceNoRoot: "尚未接入本地资源目录", resourceGroups: "组", resourceImages: "张图片",
      resourceConnect: "使用已有本地资源", resourceRescan: "重新扫描", resourceRelocate: "重新定位", resourceDisconnect: "断开目录", resourcePickerMissing: "本机目录选择器尚未接通，其他已接通操作仍可使用。",
      resourceCheck: "查询原操作", resourceCancel: "取消扫描", resourceCancelling: "正在取消", resourceSearch: "搜索名称、组 ID 或任意图片 Asset ID", resourceSearchButton: "搜索",
      resourceNextPage: "下一页", resourceImageLimit: "当前显示前 24 张图片。", resourceLocalSaveUnavailable: "本地目录素材暂未接入角色保存和模型消费。",
      resourceCache: "缓存", resourceQuota: "缓存配额", resourceSetQuota: "设置配额", resourceClear: "清理当前账号可回收缓存",
      resource_occupiedBytes: "实际占用", resource_usedBytes: "已缓存文件", resource_reclaimableBytes: "当前账号可回收", resource_unknownScopeBytes: "归属未知文件",
      resourcePacks: "扩展资源包", resourceInstall: "安装资源包", resourceUninstall: "卸载资源包", resourcePackCatalogMissing: "可安装资源包目录尚未接通。",
      resourcePackSourceMissing: "正式资源包分发源尚未接通。", resourceFilter_gender: "性别", resourceFilter_age: "年龄", resourceFilter_country: "国家或地区",
      resourceFilter_occupation: "职业", resourceFilter_temperament: "气质", resourceState_PENDING: "正在提交，请勿重复操作", resourceState_RUNNING: "操作进行中",
      resourceState_CANCEL_REQUESTED: "正在取消，等待确认", resourceState_PAUSE_REQUESTED: "正在暂停，等待确认", resourceState_PAUSED: "已暂停",
      resourceState_RECOVERY_REQUIRED: "需要核对原操作后恢复", resourceState_COMPLETED: "原操作已完成", resourceState_CANCELLED: "原操作已取消",
      resourceState_FAILED: "原操作失败", resourceState_UNKNOWN: "结果未知，原操作已保留，请先查询" });
    Object.assign(en, { localResources: "Local resources", resourceBoundary: "Manage local catalogs and cache. This page does not upload assets or generate media.", resourceMethodMissing: "This operation is not connected.",
      resourceReadFailed: "Resource read failed", resourceRoot: "Resource directory", resourceNoRoot: "No local resource directory connected", resourceGroups: "groups", resourceImages: "images",
      resourceConnect: "Use existing local resources", resourceRescan: "Rescan", resourceRelocate: "Relocate", resourceDisconnect: "Disconnect directory", resourcePickerMissing: "The native directory picker is not connected. Other available operations can still be used.",
      resourceCheck: "Check original operation", resourceCancel: "Cancel scan", resourceCancelling: "Cancelling", resourceSearch: "Search name, group ID or any image Asset ID", resourceSearchButton: "Search",
      resourceNextPage: "Next page", resourceImageLimit: "Showing the first 24 images.", resourceLocalSaveUnavailable: "Local directory assets are not connected to character saving or model use.",
      resourceCache: "Cache", resourceQuota: "Cache quota", resourceSetQuota: "Set quota", resourceClear: "Clear this account's reclaimable cache",
      resource_occupiedBytes: "Total occupied", resource_usedBytes: "Cached files", resource_reclaimableBytes: "Reclaimable by this account", resource_unknownScopeBytes: "Unknown ownership",
      resourcePacks: "Extension packs", resourceInstall: "Install pack", resourceUninstall: "Uninstall pack", resourcePackCatalogMissing: "The installable pack catalog is not connected.",
      resourcePackSourceMissing: "The official pack distribution source is not connected.", resourceFilter_gender: "Gender", resourceFilter_age: "Age", resourceFilter_country: "Country or region",
      resourceFilter_occupation: "Occupation", resourceFilter_temperament: "Temperament", resourceState_PENDING: "Submitting; do not repeat", resourceState_RUNNING: "Operation running",
      resourceState_CANCEL_REQUESTED: "Cancelling; awaiting confirmation", resourceState_PAUSE_REQUESTED: "Pausing; awaiting confirmation", resourceState_PAUSED: "Paused",
      resourceState_RECOVERY_REQUIRED: "Check the original operation before recovery", resourceState_COMPLETED: "Original operation completed", resourceState_CANCELLED: "Original operation cancelled",
      resourceState_FAILED: "Original operation failed", resourceState_UNKNOWN: "Outcome unknown. Check the retained original operation." });
    Object.assign(zh, { roleTools: "筛选与管理", resourcePreviousImages: "上一组图片", resourceNextImages: "下一组图片", publicPreviousPage: "上一页", publicCatalogPages: "素材目录分页" });
    Object.assign(en, { roleTools: "Filters and management", resourcePreviousImages: "Previous images", resourceNextImages: "Next images", publicPreviousPage: "Previous page", publicCatalogPages: "Asset catalog pages" });
    const css = `
      .bs-public-selected-thumb{display:inline-block;width:36px;height:40px;vertical-align:middle;margin-right:8px;overflow:hidden;border-radius:6px}.bs-public-selected-thumb img{width:100%;height:100%;object-fit:contain}.bs-public-selected-thumb .bs-public-image-missing{min-height:0;font-size:10px;padding:1px}.bs-public-selection>small{display:block;color:var(--dsw-alias-label-tertiary,#66708a);overflow-wrap:anywhere;font-size:11px}

      .bs-public-wizard{display:flex;flex-direction:column;gap:10px;min-width:0;font-size:13px;line-height:1.5;color:var(--dsw-alias-label-primary,#17213c)}
      .bs-public-wizard>header{display:flex;align-items:baseline;justify-content:space-between;gap:12px}.bs-public-wizard h3,.bs-public-wizard h4{font-size:14px;line-height:22px;margin:0;font-weight:600}.bs-public-wizard p{margin:4px 0}.bs-public-wizard>header p{color:var(--dsw-alias-label-tertiary,#66708a);font-size:12px}.bs-public-wizard>details{font-size:12px;color:var(--dsw-alias-label-secondary,#66708a)}
      .bs-public-steps{list-style:none;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));padding:8px 0;margin:0;gap:10px;border-bottom:1px solid var(--dsw-alias-border-l2,#dce3ef)}
      .bs-public-steps li{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-tertiary,#66708a)}
      .bs-public-steps span{border-radius:50%;background:var(--dsw-alias-bg-layer-3,#edf0f6);width:26px;height:26px;display:grid;place-items:center;flex-shrink:0}
      .bs-public-steps [aria-current=step]{color:#4d8aff}.bs-public-steps [aria-current=step] span{background:#356ff1;color:white}
      .bs-public-search{display:flex;align-items:end;gap:12px}.bs-public-search>input{flex:1;min-width:200px}.bs-public-filters{display:flex;gap:8px;align-items:end}.bs-public-filters .bs-field{min-width:78px}.bs-public-wizard select{min-height:36px;padding:0 8px;border:1px solid var(--dsw-alias-border-l1,#dfe1e5);border-radius:8px;background:var(--dsw-alias-bg-layer-2,#fff);color:inherit;font:inherit}
      .bs-public-scroll{height:auto;overflow:visible;padding:3px;min-height:180px}
      .bs-public-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
      .bs-public-card{min-width:0;padding:8px;border:1px solid var(--dsw-alias-border-l2,#dce3ef);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#f5f8ff);transition:border-color .15s,background .15s}
      .bs-public-card.is-selected,.bs-public-image.is-selected{border-color:#4d8aff;box-shadow:0 0 0 1px #4d8aff}.bs-public-card:hover{border-color:var(--dsw-alias-label-tertiary,#66708a)}
      .bs-public-card strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-height:38px;font-size:13px;line-height:19px;font-weight:550;overflow-wrap:anywhere}.bs-public-card p{font-size:12px;color:var(--dsw-alias-label-tertiary,#65738d);overflow-wrap:anywhere}
      .bs-public-images{display:flex;height:180px;overflow-x:auto;scroll-snap-type:x proximity;gap:5px;margin-bottom:8px}
      .bs-public-image{flex:0 0 100%;height:100%;padding:0;background:var(--dsw-alias-bg-layer-1,#edf0f6);border:1px solid transparent;border-radius:7px;cursor:pointer;scroll-snap-align:start;min-width:0;overflow:hidden}
      .bs-public-image img{display:block;width:100%;height:100%;object-fit:contain}.bs-public-image:disabled{opacity:.5;cursor:not-allowed}
      .bs-public-image-missing{display:grid;place-items:center;box-sizing:border-box;min-height:70px;height:100%;padding:8px;text-align:center;color:var(--dsw-alias-label-tertiary,#65738d);font-size:12px;background:var(--dsw-alias-bg-layer-2,#e9edf4)}
      .bs-public-audio-portrait{width:80px;height:80px;border:1px solid var(--dsw-alias-border-l2,#dce3ef);border-radius:50%;margin:8px auto;overflow:hidden}.bs-public-audio-portrait img{width:100%;height:100%;object-fit:contain}
      .bs-public-voice{text-align:center;display:flex;flex-direction:column;align-items:center}.bs-public-voice>.bs-button{padding:0 12px;min-height:32px;height:32px}.bs-public-voice>.bs-button:last-child{margin-top:6px;width:100%}.bs-public-info{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(210px,1fr);gap:22px}
      .bs-public-info>.bs-field,.bs-public-info>div>.bs-field{margin-bottom:16px}.bs-public-summary{padding:16px;border:1px solid var(--dsw-alias-border-l2,#dce3ef);border-radius:12px}.bs-public-summary>img{width:100%;max-height:230px;object-fit:contain;border-radius:8px}
      .bs-public-footer{display:flex;gap:12px;align-items:center;position:sticky;bottom:0;padding:12px 0;background:var(--dsw-alias-bg-layer-1,#fff);border-top:1px solid var(--dsw-alias-border-l2,#dce3ef)}
      .bs-public-selection{flex:1;min-width:0;overflow-wrap:anywhere}.bs-public-wizard button:focus-visible,.bs-public-wizard select:focus-visible{outline:2px solid #4d8aff;outline-offset:3px}.bs-character-page.is-creating>.bs-section{padding:0;border:0}.bs-character-page.is-creating{padding-bottom:0}
      @media(max-width:1000px){.bs-public-search{flex-wrap:wrap}.bs-public-grid{gap:9px}.bs-public-card{padding:6px}}
      @media(max-width:700px){.bs-public-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.bs-public-info{grid-template-columns:1fr}.bs-public-steps{font-size:12px}.bs-public-steps li{flex-direction:column}.bs-public-footer{flex-wrap:wrap}.bs-public-filters{flex-wrap:wrap}.bs-public-wizard>header{align-items:flex-start;flex-direction:column;gap:2px}}
      @media(prefers-reduced-motion:reduce){.bs-public-card{transition:none}}

      .bs-drama-tabs{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px;border-bottom:1px solid var(--dsw-alias-border-l2);font-size:14px}
      .bs-drama-tabs button{padding:12px;border:0;border-bottom:2px solid transparent;background:transparent;color:inherit;font:inherit;cursor:pointer}
      .bs-drama-tabs button[aria-selected=true]{border-bottom-color:#4d8aff;color:#4d8aff;font-weight:500}
      .bs-drama-tabs button:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
      .bs-video-providers form{display:flex;flex-direction:column;gap:14px}.bs-video-providers .bs-actions-right{flex-wrap:wrap}.bs-video-providers h4{overflow-wrap:anywhere}.bs-video-providers .bs-status{white-space:normal}
      .bs-character-page{--bs-soft-surface:color-mix(in srgb,var(--dsw-alias-label-primary,#17191d) 5%,transparent);color:var(--dsw-alias-label-primary,#17191d);padding:0 2px 28px;min-width:0}
      .bs-character-head{padding:2px 0 24px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ec)}
      .bs-character-title{margin:0;font-size:14px;line-height:22px;font-weight:650;letter-spacing:-.02em}
      .bs-character-intro{max-width:620px;margin:8px 0 0;color:var(--dsw-alias-label-tertiary,#7c828c);font-size:13px;line-height:21px}
      .bs-section{padding:24px 0;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ec)}
      .bs-section:last-child{border-bottom:0}
      .bs-section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:16px}
      .bs-section-title{margin:0;font-size:14px;line-height:22px;font-weight:620}
      .bs-section-copy{margin:4px 0 0;color:var(--dsw-alias-label-tertiary,#7c828c);font-size:12px;line-height:19px}
      .bs-status{display:flex;align-items:center;gap:8px;white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-secondary,#555b65)}
      .bs-dot{width:8px;height:8px;border-radius:50%;background:#a8adb5;box-shadow:0 0 0 3px color-mix(in srgb,#a8adb5 14%,transparent)}
      .bs-dot.is-on{background:#16a36a;box-shadow:0 0 0 3px color-mix(in srgb,#16a36a 14%,transparent)}
      .bs-dot.is-env{background:#3676f4;box-shadow:0 0 0 3px color-mix(in srgb,#3676f4 14%,transparent)}
      .bs-form-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px}
      .bs-field{display:flex;flex-direction:column;gap:7px;min-width:0}
      .bs-field+.bs-field-full{margin-top:14px}
      .bs-field-full{grid-column:1/-1}
      .bs-label{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--dsw-alias-label-secondary,#555b65);font-size:12px;line-height:18px;font-weight:550}
      .bs-input,.bs-textarea{width:100%;box-sizing:border-box;color:var(--dsw-alias-label-primary,#17191d);background:var(--dsw-alias-bg-module-platform,#fff);border:1px solid var(--dsw-alias-border-l1,#dfe1e5);border-radius:9px;outline:0;font:inherit;font-size:13px;transition:border-color .15s,box-shadow .15s}
      .bs-input{height:38px;padding:0 11px}
      .bs-textarea{min-height:78px;padding:10px 11px;line-height:20px;resize:vertical}
      .bs-input:focus,.bs-textarea:focus{border-color:#4d7cf3;box-shadow:0 0 0 3px color-mix(in srgb,#4d7cf3 14%,transparent)}
      .bs-input:disabled,.bs-textarea:disabled{color:var(--dsw-alias-label-quaternary,#a4a8af);background:var(--bs-soft-surface)}
      .bs-key-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;margin-top:14px}
      .bs-button{height:36px;padding:0 14px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dsw-alias-label-primary,#17191d);font:inherit;font-size:13px;font-weight:550;cursor:pointer;transition:background .15s,border-color .15s,opacity .15s}
      .bs-button:disabled{cursor:not-allowed;opacity:.42}
      .bs-button-primary{background:#356ff1;color:#fff}
      .bs-button-primary:hover:not(:disabled){background:#285fd9}
      .bs-button-secondary{border-color:var(--dsw-alias-border-l1,#dfe1e5);background:var(--bs-soft-surface);color:var(--dsw-alias-label-primary,#17191d)}
      .bs-button-secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,#f4f5f7)}
      .bs-button-danger{color:#d54444;border-color:color-mix(in srgb,#d54444 28%,transparent)}
      .bs-button-danger.is-confirm{background:#d54444;color:#fff;border-color:#d54444}
      .bs-feedback{margin:12px 0 0;padding:9px 11px;border-radius:8px;background:color-mix(in srgb,#356ff1 8%,transparent);color:var(--dsw-alias-label-secondary,#555b65);font-size:12px;line-height:18px}
      .bs-feedback.is-error{background:color-mix(in srgb,#d54444 9%,transparent);color:#c23b3b}
      .bs-role-shell{display:grid;grid-template-columns:minmax(180px,220px) minmax(0,1fr);min-height:414px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-module-platform,#fff)}
      .bs-role-search{margin-top:10px}.bs-role-avatar{display:block;width:48px;height:48px;overflow:hidden;margin-bottom:6px;border-radius:6px}.bs-role-avatar img{width:100%;height:100%;object-fit:contain}.bs-role-avatar .bs-public-image-missing{min-height:0;padding:2px;font-size:9px;box-sizing:border-box}
      .bs-role-editor details>summary{cursor:pointer;padding:10px 0}.bs-role-editor details>div{padding-top:10px}
      .bs-role-list{display:flex;flex-direction:column;background:var(--bs-soft-surface);border-right:1px solid var(--dsw-alias-border-l2,#e8e9ec);min-width:0}
      .bs-role-list-head{padding:12px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ec)}
      .bs-role-add{width:100%;display:flex;align-items:center;justify-content:center;gap:6px}
      .bs-role-items{list-style:none;margin:0;padding:7px;display:flex;flex-direction:column;gap:3px;overflow:auto}
      .bs-role-item{position:relative;width:100%;box-sizing:border-box;text-align:left;border:0;border-radius:8px;padding:10px 9px 10px 11px;background:transparent;color:inherit;cursor:pointer}
      .bs-role-item:hover{background:var(--dsw-alias-interactive-bg-hover,#eef0f3)}
      .bs-role-item.is-active{background:var(--dsw-alias-bg-module-platform,#fff)}
      .bs-role-item.is-active:before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:2px;border-radius:2px;background:#356ff1}
      .bs-role-name{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px;font-weight:500;line-height:19px}
      .bs-role-meta{display:flex;align-items:center;gap:5px;margin-top:4px;color:var(--dsw-alias-label-quaternary,#9aa0a9);font-size:10px;line-height:15px}
      .bs-mini-dot{width:5px;height:5px;border-radius:50%;background:#b1b5bd}.bs-mini-dot.is-ready{background:#16a36a}
      .bs-role-editor{padding:20px;min-width:0}
      .bs-editor-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:18px}
      .bs-editor-title{margin:0;font-size:14px;line-height:22px;font-weight:620}
      .bs-badge{display:inline-flex;align-items:center;height:22px;padding:0 8px;border-radius:11px;background:var(--bs-soft-surface);color:var(--dsw-alias-label-tertiary,#747a84);font-size:10px;line-height:22px;white-space:nowrap}
      .bs-badge.is-ready{background:color-mix(in srgb,#16a36a 10%,transparent);color:#12865a}
      .bs-binding-label{display:inline-flex;align-items:center;gap:7px;min-width:0}
      .bs-binding-status{color:var(--dsw-alias-label-quaternary,#999fa8);font-size:10px;line-height:15px;font-weight:500;white-space:nowrap}
      .bs-binding-status.is-bound{color:#12865a}
      .bs-asset-field{position:relative}
      .bs-asset-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:5px}
      .bs-text-action{border:0;background:transparent;padding:0;color:#356ff1;font:inherit;font-size:10px;cursor:pointer}
      .bs-reference{display:grid;grid-template-columns:112px minmax(0,1fr);gap:14px;align-items:center;padding:12px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:10px;background:var(--bs-soft-surface)}
      .bs-reference-preview{width:112px;aspect-ratio:4/3;display:grid;place-items:center;overflow:hidden;border-radius:8px;background:var(--dsw-alias-bg-module-platform,#fff);border:1px solid var(--dsw-alias-border-l2,#e8e9ec);color:var(--dsw-alias-label-quaternary,#999fa8);font-size:11px;text-align:center}
      .bs-reference-preview img{width:100%;height:100%;object-fit:cover;display:block}
      .bs-reference-copy{min-width:0}.bs-reference-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12px;font-weight:500;line-height:18px}
      .bs-reference-meta{margin:3px 0 10px;color:var(--dsw-alias-label-quaternary,#999fa8);font-size:10px;line-height:15px}
      .bs-reference-actions{display:flex;flex-wrap:wrap;gap:7px}.bs-reference-actions .bs-button{height:32px;padding:0 10px;font-size:11px}
      .bs-file-input{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}
      .bs-form-note{margin:10px 0 0;color:var(--dsw-alias-label-quaternary,#999fa8);font-size:10px;line-height:16px}
      .bs-editor-actions{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:20px;padding-top:16px;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ec)}
      .bs-actions-right{display:flex;gap:8px;margin-left:auto}
      .bs-empty{min-height:360px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;padding:24px;color:var(--dsw-alias-label-tertiary,#7c828c)}
      .bs-empty-mark{width:48px;height:48px;border-radius:50%;display:grid;place-items:center;margin-bottom:13px;background:var(--bs-soft-surface);color:var(--dsw-alias-label-secondary,#555b65);font-size:18px;font-weight:650}
      .bs-empty strong{color:var(--dsw-alias-label-primary,#17191d);font-size:14px}.bs-empty p{max-width:280px;margin:7px 0 15px;font-size:12px;line-height:19px}
      .bs-page-error{margin-top:18px;padding:14px;border:1px solid color-mix(in srgb,#d54444 25%,transparent);border-radius:9px;color:#c23b3b;font-size:12px;line-height:19px}
      .bs-tag-chips{display:flex;flex-wrap:wrap;gap:6px}.bs-tag-chip{border:1px solid var(--dsw-alias-border-l2,#dbe5ef);border-radius:16px;padding:4px 10px;background:var(--dsw-alias-bg-l2,#eef5ff);color:inherit;cursor:pointer}.bs-tag-custom{display:flex;gap:8px}.bs-tag-custom .bs-input{min-width:0;flex:1}
      .bs-library-section{padding:0}.bs-library-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.bs-library-toolbar>input{flex:1;min-width:210px}.bs-library-toolbar>select{width:165px}.bs-library-real-note{font-size:12px;line-height:18px;margin:9px 0;color:var(--dsw-alias-label-tertiary,#7c828c)}
      .bs-library-categories{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:12px 0 18px;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ec)}.bs-library-categories>button{padding:11px 12px;font:inherit;font-size:13px;border:0;border-bottom:2px solid transparent;background:transparent;color:inherit;cursor:pointer}.bs-library-categories>button[aria-pressed=true]{border-bottom-color:#4d8aff;color:#4d8aff}.bs-library-categories>.bs-library-count{margin-left:auto;font-size:12px;color:var(--dsw-alias-label-tertiary,#7c828c)}
      .bs-library-layout{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(260px,1fr);gap:20px;align-items:start}.bs-library-grid{list-style:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;padding:0;margin:0}.bs-library-card{padding:12px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:10px;background:var(--dsw-alias-bg-layer-2,#fff);min-width:0;transition:border-color .15s}.bs-library-card.is-selected{border-color:#4d8aff}.bs-library-card:hover{border-color:var(--dsw-alias-label-tertiary,#7c828c)}.bs-library-card.is-selected:hover{border-color:#4d8aff}
      .bs-library-select{display:block;width:100%;border:0;background:transparent;padding:0;color:inherit;cursor:pointer;text-align:left;font:inherit}.bs-library-select:disabled{cursor:not-allowed}.bs-library-portrait{display:grid;place-items:center;width:100%;aspect-ratio:3/4;max-height:240px;border-radius:7px;overflow:hidden;background:var(--dsw-alias-bg-layer-1,#edf0f6);color:var(--dsw-alias-label-tertiary,#7c828c);font-size:12px}.bs-library-portrait img{display:block;width:100%;height:100%;min-width:0;min-height:0;object-fit:contain}.bs-library-select strong{display:block;margin:12px 0 6px;font-size:14px;line-height:21px;overflow-wrap:anywhere}.bs-library-card .bs-badge{font-size:11px}.bs-library-status{color:var(--dsw-alias-label-secondary,#555b65);font-size:12px}.bs-library-status[data-local-status=ready]{color:var(--dsw-alias-label-primary,#17191d)}
      .bs-library-inspector{padding-left:20px;border-left:1px solid var(--dsw-alias-border-l2,#e8e9ec);min-width:0;font-size:13px}.bs-library-inspector>header{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:16px}.bs-library-inspector h3{margin:0;font-size:14px;font-weight:600}.bs-library-inspector-summary{display:grid;grid-template-columns:78px minmax(0,1fr);gap:14px;align-items:center}.bs-library-inspector-summary .bs-library-portrait{height:104px;aspect-ratio:3/4}.bs-library-inspector-summary strong{font-size:14px;overflow-wrap:anywhere}.bs-library-inspector-summary p{color:var(--dsw-alias-label-tertiary,#7c828c);font-size:12px;line-height:19px;overflow-wrap:anywhere}.bs-library-facts{display:grid;grid-template-columns:minmax(88px,1fr) minmax(0,1.2fr);gap:12px 10px;padding:18px 0;margin:18px 0 0;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ec);font-size:12px;line-height:19px}.bs-library-facts dt{color:var(--dsw-alias-label-secondary,#555b65)}.bs-library-facts dd{margin:0;overflow-wrap:anywhere}.bs-library-footer{margin:18px 0 0;padding-top:13px;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ec);font-size:12px;color:var(--dsw-alias-label-tertiary,#7c828c);line-height:19px}.bs-library-empty{grid-column:1/-1;padding:40px 12px;color:var(--dsw-alias-label-tertiary,#7c828c);font-size:13px;line-height:21px}.bs-library-editor-nav{margin:0 0 12px}.bs-library-select:focus-visible,.bs-library-categories button:focus-visible{outline:2px solid #4d8aff;outline-offset:3px}
      @media(max-width:950px){.bs-library-layout{grid-template-columns:minmax(0,1fr)}.bs-library-inspector{padding:18px 0 0;border-left:0;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ec)}.bs-library-inspector-summary{grid-template-columns:78px minmax(0,1fr)}}
      @media(max-width:680px){.bs-form-row{grid-template-columns:1fr}.bs-key-row{grid-template-columns:1fr 1fr}.bs-key-row .bs-input{grid-column:1/-1}.bs-role-shell{grid-template-columns:1fr}.bs-role-list{border-right:0;border-bottom:1px solid var(--dsw-alias-border-l2,#e8e9ec)}.bs-role-items{max-height:150px}.bs-role-editor{padding:16px}.bs-section-head{flex-direction:column}.bs-status{white-space:normal}.bs-reference{grid-template-columns:88px minmax(0,1fr)}.bs-reference-preview{width:88px}.bs-library-toolbar>input{flex-basis:100%}.bs-library-toolbar>select{flex:1}.bs-library-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}.bs-library-card{padding:8px}.bs-library-categories>button{padding:10px 8px}.bs-library-categories>.bs-library-count{width:100%;margin:0 8px 8px}}
      .bs-character-main{height:100%;min-height:0;display:flex;flex-direction:column;overflow:hidden;box-sizing:border-box;padding:16px 24px 0;padding-inline-start:max(24px,var(--dsh-frame-leading-clearance,0px));font-size:14px}
      .bs-drama-header{display:flex;align-items:center;gap:12px;flex:none;border-bottom:1px solid var(--dsw-alias-border-l2);margin-bottom:12px}
      .bs-drama-header .bs-drama-tabs{margin:0;border:0;min-width:0}.bs-return-workspace{margin-left:auto;flex-shrink:0;color:var(--dsw-alias-link)}
      .bs-drama-panel,.bs-character-content,.bs-character-main .bs-library-section,.bs-role-edit-page{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:hidden}
      .bs-drama-panel[hidden]{display:none}.bs-character-content{padding:0}.bs-role-scroll{flex:1;min-height:0;min-width:0;overflow:auto;scroll-padding-block:12px;padding:4px 4px 12px}
      .bs-role-scroll :is(input,textarea,select,button){scroll-margin-block:12px}
      .bs-character-main .bs-public-wizard{flex:1;min-height:0;overflow:hidden}.bs-public-wizard>.bs-role-scroll{flex:1}
      .bs-character-main .bs-public-footer,.bs-character-main .bs-editor-actions,.bs-fixed-actions{position:static;display:flex;align-items:center;justify-content:flex-end;flex:none;gap:8px;flex-wrap:wrap;margin:0;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1,#fff)}
      .bs-character-main .bs-actions-right{justify-content:flex-end;align-items:center;flex-wrap:wrap;gap:8px;margin-left:0}
      .bs-character-main .bs-public-footer .bs-actions-right{margin-left:auto}.bs-public-selection{font-size:12px;flex:1 1 160px}
      .bs-character-main .bs-role-shell{flex:1;min-height:0}.bs-character-main .bs-role-list{min-height:0;overflow:hidden}
      .bs-character-main .bs-role-editor{display:flex;flex-direction:column;min-height:0;padding:12px}
      .bs-character-main .bs-library-editor-nav{align-self:flex-start;flex:none;margin-bottom:8px}
      .bs-character-main .bs-video-providers{flex:1;min-height:0;display:flex;flex-direction:column;overflow:hidden;padding:0}
      .bs-character-main .bs-video-providers>.bs-section-head{flex:none;margin:0 0 8px}.bs-provider-list>.bs-section{padding:12px 0}
      .bs-video-providers>.bs-fixed-actions{margin-top:auto}
      .bs-character-main .bs-provider-editor{display:flex;flex-direction:column;flex:1;min-height:0;padding:0;gap:0;border:0}
      .bs-video-providers:has(.bs-provider-editor)>.bs-provider-list{flex:0 1 auto;max-height:30%;min-height:0}.bs-provider-fields{display:flex;flex-direction:column;gap:12px}
      .bs-provider-heading{justify-content:flex-start;align-items:center;gap:10px;flex-wrap:wrap}.bs-provider-heading select{width:auto;max-width:100%}.bs-provider-heading h4,.bs-model-field{margin:0}.bs-model-field,.bs-preset-group{padding:0;border:0;min-width:0}.bs-model-field legend,.bs-preset-group legend{margin:0 0 8px;font-weight:600}
      .bs-model-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}.bs-model-choice,.bs-flash-controls{padding:12px;border:1px solid var(--dsw-alias-border-l2,#dcdfe6);border-radius:10px}.bs-model-choice{display:grid;gap:6px;cursor:pointer}.bs-model-choice>span,.bs-key-heading,.bs-key-line,.bs-flash-controls>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}.bs-model-choice input{margin-left:auto;accent-color:var(--dsw-alias-brand,#356fd3)}.bs-model-choice:has(input:checked){border-color:var(--dsw-alias-brand,#356fd3);background:color-mix(in srgb,#5d85ce 8%,transparent)}.bs-key-heading{justify-content:flex-start}.bs-key-line>.bs-input{flex:1 1 180px}
      .bs-flash-controls>summary{cursor:pointer}.bs-flash-summary{font-size:12px;overflow-wrap:anywhere}.bs-flash-controls[open] .bs-preset-group{margin-top:14px}.bs-preset-options{display:flex;gap:6px;flex-wrap:wrap}.bs-preset-option{position:relative;cursor:pointer}.bs-preset-option input{position:absolute;opacity:0}.bs-preset-option span{display:block;padding:3px 8px;border-radius:5px;border:1px solid var(--dsw-alias-border-l2,#dcdfe6)}.bs-preset-option:has(input:checked) span,.bs-preset-option:focus-within span{border-color:var(--dsw-alias-brand,#356fd3);background:color-mix(in srgb,#5d85ce 12%,transparent)}.bs-preset-options+.bs-preset-options{margin-top:6px}
      .bs-seconds-picker{display:flex;align-items:center;gap:5px;margin-top:8px}.bs-seconds-track{flex:1;overflow-x:auto;scrollbar-width:thin}.bs-seconds-track .bs-preset-options{flex-wrap:nowrap}.bs-seconds-picker>button{border:0;background:transparent;color:inherit;font:inherit;cursor:pointer}.bs-aspect-icon{display:inline-block;width:12px;max-height:15px;margin-right:5px;border:1px solid currentColor;vertical-align:middle;border-radius:2px}
      .bs-provider-fields>.bs-section-copy{margin:0}.bs-provider-advanced{border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:9px;padding:12px;min-width:0}.bs-provider-advanced>summary{cursor:pointer;overflow-wrap:anywhere}.bs-provider-advanced>summary:focus-visible{outline:2px solid #4d8aff;outline-offset:3px}.bs-provider-advanced>.bs-field{margin-top:12px}.bs-provider-endpoint-summary{margin-left:12px;color:var(--dsw-alias-label-tertiary,#7c828c);overflow-wrap:anywhere}
      .bs-provider-pending{margin:0;padding:12px;border:1px solid color-mix(in srgb,#ba8b31 35%,transparent);border-radius:9px;background:color-mix(in srgb,#ba8b31 8%,transparent);overflow-wrap:anywhere}.bs-provider-save-note{margin-right:auto;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,#7c828c)}.bs-video-providers .bs-fixed-actions>.bs-actions-right{margin-left:auto;min-width:0;max-width:100%}.bs-video-providers .bs-fixed-actions button{height:auto;min-height:36px;white-space:normal;overflow-wrap:anywhere}
      .bs-character-content>.bs-feedback,.bs-character-content>.bs-page-error,.bs-video-providers>.bs-page-error{flex:none;max-height:96px;overflow:auto;margin:6px 0}
      @media(max-width:680px){.bs-character-main{padding-inline:12px}.bs-drama-header{gap:4px}.bs-drama-tabs button{padding:10px 8px}.bs-return-workspace{padding-inline:6px}.bs-character-main .bs-role-shell{grid-template-rows:minmax(80px,.3fr) minmax(0,1fr)}.bs-character-main .bs-role-list-head{padding:6px}.bs-character-main .bs-role-editor{padding:8px}.bs-public-footer .bs-actions-right{flex:1 1 100%}}
      @media(prefers-reduced-motion:reduce){.bs-library-card{transition:none}}
      .bs-real-wizard .bs-real-steps{grid-template-columns:repeat(3,minmax(0,1fr))}
      .bs-real-columns{display:grid;grid-template-columns:minmax(0,1fr) minmax(180px,.65fr);gap:16px;align-items:start;margin-top:12px}
      .bs-real-fields,.bs-real-reference{display:flex;flex-direction:column;gap:12px;min-width:0}
      .bs-real-reference-image{display:grid;place-items:center;aspect-ratio:4/3;max-height:220px;overflow:hidden;border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
      .bs-real-reference-image img{width:100%;height:100%;object-fit:contain}
      .bs-real-summary dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:8px 12px;margin:0}
      .bs-real-summary dd{margin:0;overflow-wrap:anywhere}.bs-real-summary dt{color:var(--dsw-alias-label-secondary)}
      @media(max-width:680px){.bs-real-columns{grid-template-columns:minmax(0,1fr)}}
      .bs-role-overview{display:flex;flex-direction:column;flex:1;min-height:0;min-width:0;overflow:hidden;padding:4px 4px 0}.bs-role-overview>.bs-library-toolbar,.bs-role-overview>.bs-library-categories{flex:none}
      .bs-role-overview>.bs-library-layout{flex:1;min-height:0;grid-template-rows:minmax(0,1fr);align-items:stretch;overflow:hidden}.bs-role-overview .bs-library-grid{min-height:0;overflow:auto;align-content:start;padding-bottom:12px}
      .bs-role-overview .bs-library-inspector{display:flex;flex-direction:column;min-height:0;overflow:hidden}.bs-role-overview .bs-library-inspector>header{flex:none;margin-bottom:12px}.bs-role-detail-scroll{flex:1;min-height:0;min-width:0;overflow:auto;scroll-padding-block:12px;padding-right:4px}
      .bs-role-identity{min-width:0}.bs-role-position{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bs-role-model-meta{display:flex;align-items:baseline;flex-wrap:wrap;gap:4px 12px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:19px}.bs-role-asset-id{flex:1 1 132px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bs-role-asset-id:focus-visible{white-space:normal;overflow-wrap:anywhere;outline:2px solid var(--dsw-alias-link);outline-offset:2px}
      .bs-role-detail-warning{margin:8px 0;font-size:12px;line-height:19px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}.bs-role-detail-warning p{margin:4px 0}.bs-role-materials{margin-top:18px;padding:16px 0;border-block:1px solid var(--dsw-alias-border-l2)}.bs-role-materials h4{margin:0 0 12px;font-size:14px;line-height:22px}
      .bs-role-material-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:12px;min-width:0}.bs-role-material-row>span:first-child{flex:0 1 100px}.bs-role-material-name{flex:1;min-width:0;overflow-wrap:anywhere}.bs-role-material-row>.bs-text-action{margin-left:auto;flex:none}
      .bs-role-voice{display:flex;align-items:center;gap:8px;flex:1 1 160px;min-width:0;flex-wrap:wrap}.bs-role-voice-content{display:flex;align-items:center;gap:8px;flex:1;min-width:0;overflow-wrap:anywhere}.bs-role-voice-portrait{display:flex;align-items:center;justify-content:center;width:36px;height:36px;flex:none;border-radius:50%;overflow:hidden;background:var(--dsw-alias-bg-layer-2)}.bs-role-voice-portrait img{width:100%;height:100%;object-fit:contain}.bs-role-voice-portrait .bs-public-image-missing{font-size:10px;line-height:12px;padding:2px;min-height:0}.bs-role-media-error{flex-basis:100%;font-size:12px;margin:4px 0;color:var(--dsw-alias-label-secondary)}
      .bs-role-detail-disclosure{padding:14px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}.bs-role-detail-disclosure>summary{display:list-item;cursor:pointer;overflow-wrap:anywhere}.bs-role-detail-disclosure>summary strong{font-size:13px;font-weight:500}.bs-role-detail-disclosure>summary span{margin-left:12px;color:var(--dsw-alias-label-tertiary);font-size:12px}.bs-role-detail-disclosure .bs-library-facts{border:0;margin:0;padding-bottom:0}
      .bs-role-detail-footer{display:flex;justify-content:flex-end;flex:none;margin-top:auto;padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}.bs-role-detail-scroll :is(button,summary){scroll-margin-block:12px}.bs-role-detail-scroll :is(button,summary):focus-visible{outline:2px solid var(--dsw-alias-link);outline-offset:2px}
      .bs-role-portrait-dialog{width:min(560px,calc(100vw - 48px));max-height:calc(100vh - 48px);box-sizing:border-box;overflow:auto;padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);font:inherit}.bs-role-portrait-dialog>header{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:12px}.bs-role-portrait-dialog>img{display:block;max-width:100%;max-height:70vh;object-fit:contain;margin:auto}.bs-role-portrait-dialog::backdrop{background:color-mix(in srgb,var(--dsw-alias-label-primary) 30%,transparent)}
      @media(max-width:950px){.bs-role-overview>.bs-library-layout{grid-template-rows:minmax(0,.7fr) minmax(0,1fr)}.bs-role-overview .bs-library-inspector{padding-top:12px}}
      .bs-preview-frame{display:block;width:100%;height:100%;min-height:1px}.bs-public-summary>.bs-preview-frame{height:auto;max-height:230px}.bs-public-summary>.bs-preview-frame img{width:100%;max-height:230px;object-fit:contain;border-radius:8px}
      .bs-library-tools{position:relative;flex:none}.bs-library-tools>summary{cursor:pointer;list-style-position:inside;padding:9px 10px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:8px}.bs-library-tools-content{position:absolute;right:0;top:calc(100% + 5px);z-index:3;display:flex;flex-direction:column;gap:8px;width:200px;padding:12px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:8px;background:var(--dsw-alias-bg-layer-1,#fff);box-shadow:0 4px 18px #0002}.bs-library-tools-content>.bs-input{width:100%}
      .bs-resource-panel{padding:4px 8px 24px}.bs-resource-section{padding:14px 0;border-top:1px solid var(--dsw-alias-border-l2,#e8e9ec)}.bs-resource-section h4{margin:0 0 10px}.bs-resource-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}.bs-resource-actions .bs-input{width:auto;max-width:100%;min-width:100px}.bs-resource-actions input{flex:1}.bs-resource-operation{margin-top:12px;padding:12px;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:8px;overflow-wrap:anywhere}.bs-resource-operation p{margin:4px 0}.bs-resource-operation .bs-button{margin:8px 8px 0 0}
      .bs-resource-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;list-style:none;padding:0}.bs-resource-grid>li,.bs-resource-grid>div{min-width:0;border:1px solid var(--dsw-alias-border-l2,#e8e9ec);border-radius:8px;padding:8px}.bs-resource-grid code{display:block;font-size:11px;overflow-wrap:anywhere}.bs-resource-detail .bs-preview-frame{height:180px!important}
      @media(max-height:700px){.bs-character-main{padding-top:8px}.bs-drama-header{margin-bottom:6px}.bs-library-categories{margin:4px 0 8px}.bs-library-categories>button{padding-block:7px}.bs-library-toolbar{gap:6px}.bs-library-toolbar>input{min-width:140px}.bs-library-toolbar>select{width:140px}.bs-role-overview .bs-library-inspector>header{margin-bottom:6px}.bs-role-detail-footer{padding-block:8px}.bs-public-wizard>.bs-public-steps{padding-block:4px}.bs-public-wizard>header p{display:none}}
      @media(min-width:681px) and (max-width:950px) and (max-height:700px){.bs-role-overview>.bs-library-layout{grid-template-columns:minmax(0,1.1fr) minmax(260px,1fr);grid-template-rows:minmax(0,1fr);gap:12px}.bs-role-overview .bs-library-inspector{padding:0 0 0 12px;border-top:0;border-left:1px solid var(--dsw-alias-border-l2,#e8e9ec)}.bs-role-overview .bs-library-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
      @media(max-width:680px){.bs-resource-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.bs-drama-header{flex-wrap:wrap}.bs-drama-header .bs-return-workspace{margin-bottom:4px}.bs-library-toolbar>input{flex-basis:0;min-width:100px}.bs-library-toolbar{gap:6px}.bs-role-overview>.bs-library-layout{grid-template-rows:76px minmax(0,1fr);gap:8px}.bs-role-overview .bs-library-grid{display:flex;gap:8px;overflow:auto;padding-bottom:4px}.bs-role-overview .bs-library-grid>li{flex:0 0 150px}.bs-role-overview .bs-library-card{height:62px;padding:5px}.bs-role-overview .bs-library-select{display:grid;grid-template-columns:38px minmax(0,1fr);grid-template-rows:auto auto;gap:2px 8px;align-items:center;height:100%}.bs-role-overview .bs-library-select .bs-library-portrait{grid-row:1/3;height:50px;max-height:50px;aspect-ratio:3/4}.bs-role-overview .bs-library-select strong{margin:0;font-size:13px;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.bs-role-overview .bs-library-select .bs-badge{justify-self:start}.bs-role-overview .bs-library-inspector{padding-top:8px}.bs-library-categories>.bs-library-count{width:auto;margin:0 0 0 auto}.bs-library-pagination{margin:4px 0;flex:none}}

      @media(max-width:680px) and (max-height:700px){.bs-library-categories{margin:2px 0 4px}.bs-role-overview>.bs-library-layout{gap:4px}.bs-role-overview .bs-library-inspector{padding-top:4px}.bs-role-overview .bs-library-inspector>header{margin-bottom:4px}}

    `;

    const styleId = "@baishang-ai/dsh-character-settings/styles";
    if (typeof document !== "undefined" && !document.querySelector(`style[data-plugin-css="${styleId}"]`)) {
      const tag = document.createElement("style");
      tag.dataset.plugin = "@baishang-ai/dsh-character-settings";
      tag.dataset.pluginCss = styleId;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    function messageOf(error) {
      return error instanceof Error ? error.message : String(error);
    }

    // Missing source metadata never identifies a real person.
    const roleCategory = character => character.publicAssets?.avatar || character.builtinAssets?.avatar ? "public" : character.roleType === "real" ? "real" : "unknown";
    function roleLocalStatus(character) {
      const local = character.readiness?.local?.state;
      if (local !== undefined) return local === "ready" ? "ready" : local === "blocked" ? "incomplete" : "unknown";
      return character.ready === true ? "ready" : character.ready === false ? "incomplete" : "unknown";
    }
    function blankDraft() {
      return {
        name: "",
        description: "",
        arkProviderConfigId: "",
        arkProviderCredentialRef: "",
        arkPersonId: "",
        arkVoiceId: "",
        doubaoVoiceId: "",
        clearArkPersonId: false,
        clearArkVoiceId: false,
        clearDoubaoVoiceId: false,
        personConfigured: false,
        voiceConfigured: false,
        doubaoVoiceConfigured: false
      };
    }

    function draftFrom(character) {
      if (!character) return blankDraft();
      return {
        ...(character.roleType === "real" ? { roleType: "real" } : {}),
        ...(character.builtinAssets ? { builtinAssets: character.builtinAssets } : {}),
        ...(character.personalityTags ? { personalityTags: [...character.personalityTags], originalPersonalityTags: character.personalityTags } : {}),
        ...(character.providerSelection ? { providerSelection: character.providerSelection, originalProviderSelection: character.providerSelection } : {}),
        ...(character.usageNotes !== undefined ? { usageNotes: character.usageNotes } : {}),
        name: character.name,
        description: character.description,
        arkProviderConfigId: character.builtinAssets ? "" : character.arkProviderConfigId ?? "legacy-ark",
        arkProviderCredentialRef: character.builtinAssets ? "" : character.arkProviderCredentialRef ?? (character.arkProviderConfigId && character.arkProviderConfigId !== "legacy-ark" ? "" : "ARK_API_KEY"),
        arkPersonId: "",
        arkVoiceId: "",
        doubaoVoiceId: "",
        clearArkPersonId: false,
        clearArkVoiceId: false,
        clearDoubaoVoiceId: false,
        personConfigured: character.personConfigured,
        voiceConfigured: character.arkHumanVoiceConfigured ?? character.voiceConfigured,
        doubaoVoiceConfigured: character.doubaoVoiceConfigured
      };
    }

    function rolePayload(draft) {
      const payload = {
        name: draft.name,
        description: draft.description,
        arkProviderConfigId: draft.arkProviderConfigId,
        arkProviderCredentialRef: draft.arkProviderCredentialRef
      };
      if (draft.roleType === "real") {
        payload.roleType = "real";
        if (!draft.arkProviderConfigId && !draft.arkProviderCredentialRef) {
          delete payload.arkProviderConfigId; delete payload.arkProviderCredentialRef;
        }
      }
      if (draft.arkPersonId.trim()) payload.arkPersonId = draft.arkPersonId.trim();
      if (draft.arkVoiceId.trim()) payload.arkVoiceId = draft.arkVoiceId.trim();
      if (draft.doubaoVoiceId.trim()) payload.doubaoVoiceId = draft.doubaoVoiceId.trim();
      if (draft.clearArkPersonId) payload.clearArkPersonId = true;
      if (draft.clearArkVoiceId) payload.clearArkVoiceId = true;
      if (draft.clearDoubaoVoiceId) payload.clearDoubaoVoiceId = true;
      if (draft.providerSelection && publicKey(draft.providerSelection) !== publicKey(draft.originalProviderSelection)) payload.providerSelection = draft.providerSelection;
      if (draft.publicAssets) payload.publicAssets = draft.publicAssets;
      if (draft.personalityTags !== undefined && publicKey(draft.personalityTags) !== publicKey(draft.originalPersonalityTags)) payload.personalityTags = draft.personalityTags;
      if (draft.usageNotes !== undefined) payload.usageNotes = normalizeRoleText(draft.usageNotes);
      if (draft.builtinAssets) {
        const assets = draft.builtinAssets;
        return { name: payload.name, description: payload.description,
          ...(payload.personalityTags !== undefined ? { personalityTags: payload.personalityTags } : {}),
          ...(payload.usageNotes !== undefined ? { usageNotes: payload.usageNotes } : {}),
          builtinAssets: { source: assets.source, catalogVersion: assets.catalogVersion,
            avatar: { groupId: assets.avatar?.groupId, assetId: assets.avatar?.assetId }, voice: { assetId: assets.voice?.assetId } } };
      }
      return payload;
    }

    function projectedVideoReady(draft) {
      const person = !draft.clearArkPersonId && (draft.personConfigured || draft.arkPersonId.trim().length > 0);
      const voice = !draft.clearArkVoiceId && (draft.voiceConfigured || draft.arkVoiceId.trim().length > 0);
      return !draft.builtinAssets && person && voice;
    }

    function projectedAudioReady(draft) {
      const voice = !draft.clearDoubaoVoiceId && (draft.doubaoVoiceConfigured || draft.doubaoVoiceId.trim().length > 0);
      return !draft.builtinAssets && voice;
    }

    function projectedReady(draft) {
      return projectedVideoReady(draft) || projectedAudioReady(draft);
    }

    function field(label, child, className) {
      return h("label", { key: typeof label === "string" ? label : undefined, className: `bs-field${className ? ` ${className}` : ""}` },
        h("span", { className: "bs-label" }, label),
        child
      );
    }

    function bindingLabel(label, bound, t) {
      return h("span", { className: "bs-binding-label" },
        h("span", null, label),
        h("span", { className: `bs-binding-status${bound ? " is-bound" : ""}` }, bound ? t("bound") : t("unbound"))
      );
    }

    function formatBytes(value) {
      if (!Number.isFinite(value)) return "";
      if (value < 1024) return `${value} B`;
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
      return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    }

    Object.assign(zh, { publicSource: "素材来源", publicBuiltinSource: "内置素材", publicRemoteSource: "方舟公共目录", publicFilter_country: "国家或地区",
      publicBuiltinSubset: "内置目录", publicBuiltinPending: "待远端绑定", publicBuiltinPreviewMissing: "内置素材预览不可用，已保存的选择仍保留。", publicBuiltinDraft: "内置头像与参考音频可直接保存。保存不会调用生成服务。",
      publicBuiltinCatalogChanged: "内置目录已更新，已选素材仍保留，请重新选择。", publicReselect: "重新选择素材" });
    Object.assign(en, { publicSource: "Asset source", publicBuiltinSource: "Built-in assets", publicRemoteSource: "Ark public catalog", publicFilter_country: "Country or region",
      publicBuiltinSubset: "Built-in catalog", publicBuiltinPending: "Remote binding pending", publicBuiltinPreviewMissing: "Built-in preview unavailable. Your saved selection is retained.", publicBuiltinDraft: "Built-in portraits and reference audio can be saved locally. Saving does not call a generation service.",
      publicBuiltinCatalogChanged: "The built-in catalog changed. Your selection is retained; select assets again.", publicReselect: "Select assets again" });

    // Public data is requested only through the existing member-owned route.
    async function publicRead(view, input, signal) {
      const query = new URLSearchParams({ view });
      if (input !== undefined) query.set("input", JSON.stringify(input));
      if (new TextEncoder().encode(query.toString()).length > 8192) throw new Error("INPUT_TOO_LARGE");
      const response = await fetch(ROUTE + "?" + query, { credentials: "same-origin", cache: "no-store", signal });
      const body = await response.json();
      if (!response.ok || body.ok !== true || !body.data) throw new Error("PUBLIC_READ_FAILED");
      return body.data;
    }
    const publicBinding = selection => ({ configId: selection.configId, revision: selection.revision, credentialRef: selection.credentialRef });
    const publicKey = value => JSON.stringify(value, (_key, row) => row && typeof row === "object" && !Array.isArray(row) ? Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]])) : row);
    const normalizeRoleText = value => value.normalize("NFKC").trim();
    const roleTextLength = value => Array.from(normalizeRoleText(value)).length;
    function RoleTags({ draft, setDraft, disabled, t }) {
      const [error, setError] = React.useState(false);
      const tags = draft.personalityTags ?? [], input = draft.personalityTagInput ?? "";
      const add = value => {
        const tag = normalizeRoleText(value);
        if (!tag || tags.length >= 8 || Array.from(tag).length > 24 || tags.includes(tag)) { setError(true); return; }
        setDraft(old => ({ ...old, personalityTags: [...tags, tag], personalityTagInput: "" })); setError(false);
      };
      return h("div", { className: "bs-field bs-role-tags", role: "group", "aria-label": t("publicTags") },
        h("span", { className: "bs-label" }, t("publicTags")),
        h("div", { className: "bs-tag-chips" }, tags.map((tag, index) => h("button", { type: "button", key: tag, disabled,
          className: "bs-tag-chip", "aria-label": t("publicRemoveTag") + ': ' + tag,
          onClick: () => { setDraft(old => ({ ...old, personalityTags: tags.filter((_tag, at) => at !== index) })); setError(false); } }, tag, " ×"))),
        h("select", { className: "bs-input", value: "", disabled: disabled || tags.length >= 8, "aria-label": t("publicChooseTag"),
          onChange: event => add(event.target.value) }, h("option", { value: "", disabled: true }, t("publicChooseTag")),
          [t("publicTagNatural"), t("publicTagFriendly"), t("publicTagClear")].filter(tag => !tags.includes(tag)).map(tag => h("option", { value: tag, key: tag }, tag))),
        h("div", { className: "bs-tag-custom" }, h("input", { className: "bs-input", value: input, disabled, "aria-label": t("publicCustomTag"),
          placeholder: t("publicTagsHint"), onChange: event => { setDraft(old => ({ ...old, personalityTagInput: event.target.value })); setError(false); } }),
          h("button", { className: "bs-button bs-button-secondary", type: "button", disabled, onClick: () => add(input) }, t("publicAddTag"))),
        error ? h("p", { role: "alert" }, t("publicTagsInvalid")) : input.trim() ? h("small", null, t("publicTagPending")) : null);
    }
    function safePreview(result, input) {
      if (result.status !== "AVAILABLE" || result.assetId !== input.assetId || result.kind !== input.kind || result.usage !== input.usage
        || publicKey(result.binding) !== publicKey(input.binding) || publicKey(result.scope) !== publicKey(input.scope)) return null;
      if (typeof result.url !== "string" || !result.url.trim()) return null;
      if (result.expiresAt != null && (!Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= Date.now())) return null;
      const url = new URL(result.url, window.location.href);
      if (url.username || url.password || (url.protocol !== "https:" && !(url.protocol === "http:" && url.origin === window.location.origin))) return null;
      return url.href;
    }
    const BUILTIN_SOURCE = "BUNDLED_ARK_PUBLIC";
    const builtinVersion = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
    function safeBuiltinPreview(result, input) {
      if (result.status !== "AVAILABLE" || result.source !== BUILTIN_SOURCE || !builtinVersion(input.catalogVersion)
        || result.catalogVersion !== input.catalogVersion || result.kind !== input.kind || result.assetId !== input.assetId || result.usage !== input.usage
        || !["avatar", "audio"].includes(input.kind) || !["image", "audio"].includes(input.usage) || input.kind === "avatar" && input.usage !== "image"
        || !(input.usage === "image" ? result.mimeType === "image/png" : ["audio/mpeg", "audio/wav"].includes(result.mimeType))
        || !Number.isSafeInteger(result.bytes) || result.bytes <= 0 || result.bytes > 8388608 || !builtinVersion(result.sha256)
        || typeof result.base64 !== "string" || result.base64.length > Math.ceil(8388608 / 3) * 4
        || result.base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.base64)) return null;
      const decoded = atob(result.base64);
      if (decoded.length !== result.bytes) return null;
      return URL.createObjectURL(new Blob([Uint8Array.from(decoded, char => char.charCodeAt(0))], { type: result.mimeType }));
    }
    const PreviewScopeContext = React.createContext("");
    const PREVIEW_MEMORY_LIMIT = 32 * 1024 * 1024, PREVIEW_READ_RESERVE = 8 * 1024 * 1024;
    function previewPngBudget(result) {
      if (result.mimeType !== "image/png" || !Number.isSafeInteger(result.bytes) || result.bytes < 24 || result.bytes > PREVIEW_READ_RESERVE
        || typeof result.base64 !== "string" || result.base64.length !== 4 * Math.ceil(result.bytes / 3)
        || !/^[A-Za-z0-9+/]*={0,2}$/.test(result.base64)) throw new Error("PREVIEW_FORMAT_INVALID");
      const header = Uint8Array.from(atob(result.base64.slice(0, 32)), char => char.charCodeAt(0));
      if (![137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82].every((value, index) => header[index] === value)) throw new Error("PREVIEW_FORMAT_INVALID");
      const view = new DataView(header.buffer), width = view.getUint32(16), height = view.getUint32(20);
      const bytes = result.bytes + width * height * 4;
      if (!width || !height || width > 8192 || height > 8192 || bytes > PREVIEW_MEMORY_LIMIT) throw new Error("PREVIEW_MEMORY_LIMIT");
      return { bytes, width, height };
    }
    function safeResourcePreview(result, input) {
      if (result.status !== "AVAILABLE" || !["LOCAL_RESOURCE_ROOT", "PERSISTENT_CACHE"].includes(result.source)
        || result.assetId !== input.assetId || result.contentSha256 !== input.contentSha256 || !builtinVersion(result.contentSha256)
        || result.mimeType !== "image/png" || typeof result.url === "string") return null;
      const decoded = atob(result.base64);
      if (decoded.length !== result.bytes) return null;
      return URL.createObjectURL(new Blob([Uint8Array.from(decoded, char => char.charCodeAt(0))], { type: result.mimeType }));
    }
    // One physical pool for every owner, list and detail. An abandoned read/decode
    // keeps its slot until it settles; aborting fetch alone is not Host cancellation.
    function createPublicPreviewPool() {
      const jobs = new Map();
      let active = 0, retainedBytes = 0, retainedEntries = 0, sequence = 0;
      const queue = () => [...jobs.values()].filter(job => job.state === "queued").sort((a, b) => b.priority - a.priority || a.order - b.order);
      const notify = (job, url) => { for (const listener of job.listeners) listener(url); };
      const free = job => {
        if (job.objectUrl) URL.revokeObjectURL(job.objectUrl);
        if (job.image) { job.image.onload = null; job.image.onerror = null; job.image.removeAttribute("src"); }
        job.objectUrl = null; job.image = null; job.url = null;
        if (job.reserved) { retainedEntries--; retainedBytes -= job.bytes; job.reserved = false; job.bytes = 0; }
      };
      const dispose = job => {
        free(job);
        if (jobs.get(job.key) === job) jobs.delete(job.key);
      };
      const run = async job => {
        // Do not abort this read on scope changes: the old Host work must keep
        // occupying the same physical slot even when it ignores cancellation.
        const result = await publicRead(job.view, job.input);
        if (!job.listeners.size) return;
        const controlled = job.view !== "public-preview", budget = controlled ? previewPngBudget(result) : null;
        if (budget) {
          if (retainedBytes - job.bytes + budget.bytes > PREVIEW_MEMORY_LIMIT) {
            // Drop the encoded response before waiting. Reserve its known full
            // size on the next read, so four growing reservations cannot deadlock.
            job.neededBytes = budget.bytes; job.state = "deferred"; return;
          }
          retainedBytes += budget.bytes - job.bytes; job.bytes = budget.bytes;
        }
        if (!job.listeners.size) return;
        const url = job.view === "builtin-preview" ? safeBuiltinPreview(result, job.input)
          : job.view === "resource-preview" ? safeResourcePreview(result, job.input) : safePreview(result, job.input);
        if (!url) throw new Error("PREVIEW_UNAVAILABLE");
        job.url = url; job.objectUrl = controlled ? url : null; job.state = "decoding";
        const image = new Image(); job.image = image; image.decoding = "async"; image.referrerPolicy = "no-referrer";
        await new Promise((resolve, reject) => {
          image.onerror = () => reject(new Error("PREVIEW_DECODE_FAILED"));
          image.onload = () => { if (typeof image.decode === "function") image.decode().then(resolve, reject); else resolve(); };
          image.src = url;
        });
        if (!job.listeners.size) return;
        if (!image.naturalWidth || !image.naturalHeight || budget && (image.naturalWidth !== budget.width || image.naturalHeight !== budget.height)) throw new Error("PREVIEW_FORMAT_INVALID");
        const bytes = budget ? budget.bytes : image.naturalWidth * image.naturalHeight * 4;
        if (!Number.isSafeInteger(bytes) || bytes > PREVIEW_MEMORY_LIMIT || !controlled && bytes > job.bytes) throw new Error("PREVIEW_MEMORY_LIMIT");
        retainedBytes += bytes - job.bytes; job.bytes = bytes;
        if (!job.listeners.size) return;
        job.state = "ready"; notify(job, url);
      };
      const pump = () => {
        for (const job of queue()) {
          if (active >= 4 || retainedEntries >= 64) break;
          // Legacy remote URLs lack encoded-size/pixel metadata. Reserve the
          // whole budget until decode; reject oversized results. This bounds
          // our cache, not the browser's unreported transient decode memory.
          if (job.view === "public-preview" && active > 0) break;
          const bytes = job.view === "public-preview" ? PREVIEW_MEMORY_LIMIT - retainedBytes : Math.max(PREVIEW_READ_RESERVE, job.neededBytes ?? 0);
          if (bytes <= 0) break;
          if (retainedBytes + bytes > PREVIEW_MEMORY_LIMIT) break;
          job.state = "reading"; job.reserved = true; job.bytes = bytes;
          active++; retainedEntries++; retainedBytes += bytes;
          void run(job).catch(() => { job.state = "failed"; notify(job, null); }).finally(() => {
            active--;
            if (job.state === "deferred" && job.listeners.size) { free(job); job.state = "queued"; }
            else if (job.state !== "ready" || !job.listeners.size) dispose(job);
            pump();
          });
        }
      };
      return {
        request(key, view, input, priority, listener) {
          let job = jobs.get(key);
          if (!job) {
            if (queue().length >= 64) { listener(null); return { release() {}, promote() {} }; }
            job = { key, view, input, priority, listeners: new Set(), order: ++sequence, state: "queued", bytes: 0 };
            jobs.set(key, job);
          }
          job.priority = Math.max(job.priority, priority); job.listeners.add(listener);
          if (job.state === "ready") listener(job.url);
          pump();
          let released = false;
          return {
            promote(value) { if (!released) { job.priority = Math.max(job.priority, value); pump(); } },
            release() {
              if (released) return;
              released = true; job.listeners.delete(listener);
              if (!job.listeners.size && ["queued", "ready"].includes(job.state)) dispose(job);
              pump();
            }
          };
        },
        stats() { return { active, entries: retainedEntries, bytes: retainedBytes, queued: queue().length }; }
      };
    }
    const publicPreviewPool = createPublicPreviewPool();
    function PublicImage({ reference, selection, source, catalogVersion, active, t, compact = false, previewScope, priority }) {
      const inheritedScope = React.useContext(PreviewScopeContext), scope = previewScope ?? inheritedScope;
      const builtin = source === BUILTIN_SOURCE, local = source === "LOCAL_RESOURCE";
      const input = !reference ? null : builtin ? { kind: reference.kind, assetId: reference.assetId, usage: reference.usage, catalogVersion }
        : local ? { rootId: reference.rootId, revision: reference.revision, assetId: reference.assetId, contentSha256: reference.contentSha256 }
        : selection ? { ...reference, binding: publicBinding(selection), scope: selection.scope } : null;
      const valid = !!input && (builtin ? builtinVersion(catalogVersion) && input.usage === "image" : local ? builtinVersion(input.revision) && builtinVersion(input.contentSha256) : input.usage === "image");
      const identity = publicKey([scope, builtin ? BUILTIN_SOURCE : local ? "LOCAL_RESOURCE" : "REMOTE", input]), [loaded, setLoaded] = React.useState(null);
      const root = React.useRef(null);
      React.useLayoutEffect(() => {
        if (!active || !valid || !root.current) return;
        let current = true, near = false, visible = false, handle = null;
        const detail = priority === 3 || !!root.current.closest?.(".bs-library-inspector,.bs-role-portrait-dialog,.bs-public-summary,.bs-public-selected-thumb");
        const update = () => {
          if (!current) return;
          if (!near && !visible) { handle?.release(); handle = null; setLoaded(null); return; }
          const rank = detail ? 3 : visible ? 2 : 1;
          if (handle) handle.promote(rank);
          else handle = publicPreviewPool.request(identity, builtin ? "builtin-preview" : local ? "resource-preview" : "public-preview", input, rank,
            url => { if (current) setLoaded({ identity, url }); });
        };
        let viewport, prefetch;
        if (typeof IntersectionObserver === "function") {
          viewport = new IntersectionObserver(entries => { visible = entries.some(entry => entry.isIntersecting); update(); });
          prefetch = new IntersectionObserver(entries => { near = entries.some(entry => entry.isIntersecting); update(); }, { rootMargin: "300px" });
          viewport.observe(root.current); prefetch.observe(root.current);
        } else { near = true; visible = true; update(); }
        return () => { current = false; viewport?.disconnect(); prefetch?.disconnect(); handle?.release(); setLoaded(null); };
      }, [identity, active, valid, priority]);
      // Ordinary effects run too late for this boundary: a new owner/reference
      // renders a placeholder immediately and waits for its own intersection.
      const src = active && valid && loaded?.identity === identity ? loaded.url : null;
      return h("span", { ref: root, className: "bs-preview-frame", "data-preview-state": src ? "ready" : "placeholder" },
        src ? h("img", { src, alt: "", decoding: "async", referrerPolicy: "no-referrer", onError: () => setLoaded(null) })
          : h("span", { className: "bs-public-image-missing", ...(compact ? { role: "img",
            title: t(builtin ? "publicBuiltinPreviewMissing" : "publicImageMissing"),
            "aria-label": t(builtin ? "publicBuiltinPreviewMissing" : "publicImageMissing") } : {}) },
            compact ? "—" : t(builtin ? "publicBuiltinPreviewMissing" : "publicImageMissing")));
    }
    const builtinReference = (assets, kind, usage) => {
      const assetId = kind === "avatar" ? assets?.avatar?.assetId : assets?.voice?.assetId;
      return assetId ? { kind, assetId, usage } : null;
    };
    function BuiltinRoleSummary({ assets, active, t, compact = false, source = BUILTIN_SOURCE, selection }) {
      const builtin = source === BUILTIN_SOURCE;
      const voice = assets?.voice;
      const reference = builtin ? builtinReference(assets, "audio", "audio") : voice?.previewRef;
      const audio = React.useRef(null), request = React.useRef(null), objectUrl = React.useRef(null), timeout = React.useRef(null);
      const [playing, setPlaying] = React.useState(false), [loading, setLoading] = React.useState(false), [error, setError] = React.useState(false);
      const stop = (node = audio.current) => {
        request.current?.abort(); request.current = null;
        clearTimeout(timeout.current); timeout.current = null;
        if (node) { node.pause(); node.removeAttribute("src"); node.load(); }
        if (objectUrl.current) URL.revokeObjectURL(objectUrl.current); objectUrl.current = null;
        setPlaying(false); setLoading(false);
      };
      React.useLayoutEffect(() => {
        const node = audio.current; stop(); setError(false);
        return () => stop(node);
      }, [active, publicKey(assets), publicKey(selection), source]);
      const play = async () => {
        const wasPlaying = playing; stop(); setError(false);
        if (wasPlaying || !active || !reference || (!builtin && !selection)) return;
        const control = new AbortController(); request.current = control; setLoading(true);
        const timer = setTimeout(() => { if (request.current === control) { stop(); setError(true); } }, 15000); timeout.current = timer;
        const input = builtin ? { ...reference, catalogVersion: assets.catalogVersion }
          : { ...reference, binding: publicBinding(selection), scope: selection.scope };
        try {
          const result = await publicRead(builtin ? "builtin-preview" : "public-preview", input, control.signal);
          if (control.signal.aborted || request.current !== control) return;
          const url = builtin ? safeBuiltinPreview(result, input) : safePreview(result, input);
          if (!url || !audio.current) { if (url) URL.revokeObjectURL(url); throw new Error("PREVIEW_UNAVAILABLE"); }
          if (builtin) objectUrl.current = url;
          audio.current.src = url;
          await audio.current.play();
          if (!control.signal.aborted && request.current === control) { setPlaying(true); setLoading(false); }
        } catch { if (request.current === control) { stop(); setError(true); } }
        finally { clearTimeout(timer); if (timeout.current === timer) timeout.current = null; }
      };
      if (compact) return h("div", { className: "bs-role-voice" },
        h("div", { className: "bs-role-voice-content" },
          h("span", { className: "bs-role-voice-portrait" }, h(PublicImage, {
            reference: builtin ? builtinReference(assets, "audio", "image") : voice?.officialImage,
            selection, source, catalogVersion: assets?.catalogVersion, active, t, compact: true })),
          h("span", null, voice?.name || t("roleNotProvided"))),
        h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: !active || loading || !reference || (!builtin && !selection),
          onClick: () => { void play(); } }, t(loading ? "loading" : playing ? "publicPause" : "publicListen")),
        h("audio", { ref: audio, preload: "none", onEnded: () => stop(), onError: () => { stop(); setError(true); } }),
        !reference || error ? h("p", { className: "bs-role-media-error", role: "alert" }, t(builtin ? "publicBuiltinPreviewMissing" : "publicAudioError")) : null);
      return h("div", { className: "bs-public-summary", "data-builtin-selection": assets.catalogVersion },
        h(PublicImage, { reference: builtinReference(assets, "avatar", "image"), source: BUILTIN_SOURCE, catalogVersion: assets.catalogVersion, active, t }),
        h("p", null, assets.avatar.name),
        h(PublicImage, { reference: builtinReference(assets, "audio", "image"), source: BUILTIN_SOURCE, catalogVersion: assets.catalogVersion, active, t }),
        h("p", null, assets.voice.name),
        h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: !active || loading, onClick: () => { void play(); } }, t(loading ? "loading" : playing ? "publicPause" : "publicListen")),
        h("audio", { ref: audio, preload: "none", onEnded: () => stop(), onError: () => { stop(); setError(true); } }),
        error ? h("p", { role: "alert" }, t("publicBuiltinPreviewMissing")) : null);
    }
    function RolePortrait({ character, active, t }) {
      const image = character.referenceImage;
      const url = image && /^[a-f0-9]{64}$/.test(image.sha256 ?? '')
        && image.url === REFERENCE_IMAGE_ROUTE + '/' + encodeURIComponent(character.id) + '?v=' + image.sha256 ? image.url : null;
      const [failed, setFailed] = React.useState(false);
      React.useEffect(() => setFailed(false), [url]);
      if (url && !failed && active) return h('img', { src: url, alt: '', loading: 'lazy', onError: () => setFailed(true) });
      if (character.builtinAssets?.avatar && active) return h(PublicImage, { reference: builtinReference(character.builtinAssets, "avatar", "image"),
        source: BUILTIN_SOURCE, catalogVersion: character.builtinAssets.catalogVersion, active, t });
      if (character.publicAssets?.avatar && active) return h(PublicImage, { reference: character.publicAssets.avatar.previewRef, selection: character.providerSelection, active, t });
      return h('span', { className: 'bs-public-image-missing' }, t('roleImageMissing'));
    }
    function RolePortraitPreview({ character, active, onClose, t }) {
      const dialog = React.useRef(null);
      React.useEffect(() => { dialog.current.showModal(); }, []);
      return h("dialog", { ref: dialog, className: "bs-role-portrait-dialog", "aria-label": t("rolePortraitAsset") + " · " + character.name,
        onCancel: onClose, onClose },
        h("header", null, h("strong", null, character.name),
          h("button", { type: "button", className: "bs-button bs-button-secondary", onClick: onClose }, t("roleClosePreview"))),
        h(RolePortrait, { character, active, t }));
    }
    function RoleDetailInspector({ character, videoConfig, videoConfigState, active, disabled, openSection, editButton, t }) {
      const [preview, setPreview] = React.useState(false);
      React.useEffect(() => { if (!active) setPreview(false); }, [active]);
      const assets = character.builtinAssets ?? character.publicAssets;
      const builtin = !!character.builtinAssets, category = roleCategory(character);
      const profile = roleVideoProfile(videoConfig, builtin ? null : character);
      const configured = profile?.credential?.configured === true && VIDEO_MODELS.includes(profile.model);
      // Public catalog asset IDs are explicit fields. Private asset booleans do not reveal an ID.
      const assetId = typeof assets?.avatar?.assetId === "string" && assets.avatar.assetId.trim() ? assets.avatar.assetId : null;
      const portrait = !!(character.referenceImage || assets?.avatar);
      const issues = [...new Set([...(character.readiness?.filled?.reasons ?? []), ...(character.readiness?.local?.reasons ?? [])])];
      const reasonText = reason => {
        const key = { BUILTIN_REFERENCE_ONLY: "roleBuiltinExecutionUnavailable", ROLE_ASSETS_INCOMPLETE: "roleAssetsIncomplete",
          CURRENT_PROVIDER_NOT_CHECKED: "roleProviderUnchecked" }[reason];
        return key ? t(key) : reason;
      };
      const manual = manualArkRole(character);
      return h("aside", { className: "bs-library-inspector", "data-role-inspector": character.id, "aria-label": t("roleDetails") },
        h("header", null, h("h3", null, t("roleDetails")), h("span", { className: "bs-badge" }, t("roleCardType_" + category))),
        h("div", { className: "bs-role-detail-scroll" },
          h("div", { className: "bs-library-inspector-summary" },
            h("div", { className: "bs-library-portrait" }, h(RolePortrait, { character, active, t })),
            h("div", { className: "bs-role-identity" }, h("strong", null, character.name),
              h("p", { className: "bs-role-position", title: character.description || undefined }, character.description || t("roleCategory_" + category)),
              h("div", { className: "bs-role-model-meta" },
                !builtin && !manual ? h("span", { title: configured ? profile.name + " · " + videoModelLabel(profile.model) : undefined },
                  profile?.name || t("roleProviderUnknown")) : null,
                h("span", { className: "bs-role-asset-id", tabIndex: 0, title: assetId || undefined,
                  "aria-label": t("roleAssetId") + ": " + (assetId ?? t("roleNotProvided")) }, t("roleAssetId") + ": " + (assetId ?? t("roleNotProvided")))))),
          !manual && (videoConfigState === "loading" ? h("p", { className: "bs-section-copy", role: "status" }, t("loading")) : !configured ? h("div", { className: "bs-role-detail-warning", role: "alert" },
            h("p", null, t(videoConfigState === "error" ? "videoLoadFailed" : builtin ? "roleDefaultUnavailable" : "videoOldBinding")),
            h("button", { type: "button", className: "bs-text-action", disabled, onClick: () => openSection("models") }, t("roleOpenModels"))) : null),
          issues.length ? h("div", { className: "bs-role-detail-warning", role: "status" }, issues.map(reason => h("p", { key: reason }, reasonText(reason)))) : null,
          h("section", { className: "bs-role-materials", "aria-label": t("roleAppearanceAndVoice") },
            h("h4", null, t("roleAppearanceAndVoice")),
            h("div", { className: "bs-role-material-row" }, h("span", null, t("rolePortraitAsset")),
              h("span", { className: "bs-role-material-name" }, assets?.avatar?.name || (character.referenceImage ? character.name : t("roleNotProvided"))),
              h("button", { type: "button", className: "bs-text-action", disabled: !active || !portrait, onClick: () => setPreview(true) }, t("roleViewPortrait"))),
            !portrait ? h("p", { className: "bs-role-detail-warning", role: "status" }, t("roleImageMissing")) : null,
            h("div", { className: "bs-role-material-row bs-role-audio-row" }, h("span", null, t("roleVideoVoice")),
              assets ? h(BuiltinRoleSummary, { assets, source: builtin ? BUILTIN_SOURCE : "REMOTE", selection: character.providerSelection,
                active: active && !disabled, compact: true, t }) : h("p", { className: "bs-section-copy" }, t("roleVoicePreviewUnavailable")))),
          h("details", { className: "bs-role-detail-disclosure" },
            h("summary", null, h("strong", null, t("roleInformation"))),
            h("dl", { className: "bs-library-facts" },
              h("dt", null, t("description")), h("dd", null, character.description || t("roleNotProvided")),
              h("dt", null, t("publicTags")), h("dd", null, character.personalityTags?.join(" · ") || t("roleNotProvided")),
              h("dt", null, t("publicNotes")), h("dd", null, character.usageNotes || t("roleNotProvided")))),
          h("details", { className: "bs-role-detail-disclosure" },
            h("summary", null, h("strong", null, t("roleMaterialInformation"))),
            h("dl", { className: "bs-library-facts" },
              h("dt", null, t("publicSource")), h("dd", null, t(builtin ? "publicBuiltinSource" : character.publicAssets ? "publicRemoteSource" : "roleLocalReference")),
              category !== "public" || character.doubaoVoiceConfigured ? h(React.Fragment, null,
                h("dt", null, t("doubaoVoiceId")), h("dd", null, t(character.doubaoVoiceConfigured === true ? "bound" : "unbound"))) : null))),
        h("footer", { className: "bs-role-detail-footer" }, editButton(character)),
        preview ? h(RolePortraitPreview, { character, active, t, onClose: () => setPreview(false) }) : null);
    }
    function usePublicPage(kind, selection, active, source = "REMOTE", previewScope) {
      const inheritedScope = React.useContext(PreviewScopeContext), scope = previewScope ?? inheritedScope;
      const builtin = source === BUILTIN_SOURCE, filterNames = ["gender", "age", builtin ? "country" : "nationality"];
      const [query, setQuery] = React.useState("");
      const [filters, setFilters] = React.useState({ gender: null, age: null, country: null, nationality: null });
      const [page, setPage] = React.useState({ items: [], status: "IDLE", nextCursor: null, hasMore: false, visible: 8 });
      const request = React.useRef(null), sequence = React.useRef(0), cursors = React.useRef(new Set());
      const version = React.useRef(null);
      const normalizedQuery = normalizeRoleText(query);
      const requestedFilters = Object.fromEntries(filterNames.map(name => [name, filters[name] ?? null]));
      const key = publicKey([scope, kind, source, builtin ? null : selection, normalizedQuery, requestedFilters]);
      const filterChoices = React.useRef({ gender: [], age: [], nationality: [] });
      React.useEffect(() => { filterChoices.current = { gender: [], age: [], nationality: [] }; }, [scope, source, publicKey(selection)]);
      const latest = React.useRef(null); latest.current = { key, active };
      const load = async (append = false) => {
        if (!active || (!builtin && !selection) || request.current) return;
        if (normalizedQuery.length > 200) { setPage(old => ({ ...old, status: "ERROR", error: true })); return; }
        const control = new AbortController(); request.current = control;
        const id = ++sequence.current, entered = key, cursor = append ? page.nextCursor : null;
        const input = { kind, ...(!builtin ? { binding: publicBinding(selection), scope: selection.scope } : {}),
          query: normalizedQuery, filters: requestedFilters, cursor };
        setPage(old => ({ ...(old.key === entered ? old : { items: [], nextCursor: null, hasMore: false, visible: 8 }), key: entered, status: "LOADING", error: false }));
        const timer = setTimeout(() => control.abort(), 15000);
        try {
          const result = await publicRead(builtin ? "builtin-assets" : "public-assets", input, control.signal);
          if (control.signal.aborted || id !== sequence.current || entered !== latest.current.key || !latest.current.active) return;
          if (result.kind !== kind || result.query !== input.query || publicKey(result.filters) !== publicKey(requestedFilters)
            || (builtin ? result.source !== BUILTIN_SOURCE || !builtinVersion(result.catalogVersion) || append && result.catalogVersion !== version.current
              : publicKey(result.binding) !== publicKey(input.binding) || publicKey(result.scope) !== publicKey(input.scope))) throw new Error("CATALOG_SCOPE_MISMATCH");
          if (result.status === "UNAVAILABLE") { setPage({ key: entered, items: [], status: "UNAVAILABLE", nextCursor: null, hasMore: false, visible: 8 }); return; }
          if (result.status !== "AVAILABLE" || !Array.isArray(result.items) || typeof result.hasMore !== "boolean"
            || (result.hasMore && (typeof result.nextCursor !== "string" || !result.nextCursor || cursors.current.has(result.nextCursor)))) throw new Error("PAGE_INVALID");
          if (builtin && (!filterNames.every(name => Array.isArray(result.facets?.[name]) && result.facets[name].every(value => typeof value === "string"))
            || !Number.isSafeInteger(result.total) || result.total < result.items.length
            || !result.items.every(item => item?.kind === kind && item.status === "AVAILABLE" && typeof item.name === "string"
              && (kind === "avatar" ? typeof item.groupId === "string" && Array.isArray(item.images) && item.images.length > 0
                && item.images.every(asset => typeof asset.assetId === "string" && asset.status === "AVAILABLE" && asset.previewRef?.assetId === asset.assetId
                  && asset.previewRef.kind === "avatar" && asset.previewRef.usage === "image")
                : typeof item.assetId === "string" && item.previewRef?.assetId === item.assetId && item.previewRef.kind === "audio" && item.previewRef.usage === "audio"
                  && item.officialImage?.assetId === item.assetId && item.officialImage.kind === "audio" && item.officialImage.usage === "image")))) throw new Error("PAGE_INVALID");
          if (builtin) version.current = result.catalogVersion;
          if (result.nextCursor) cursors.current.add(result.nextCursor);
          if (!builtin) for (const name of ["gender", "age", "nationality"]) filterChoices.current[name] = [...new Set([
            ...filterChoices.current[name], ...result.items.map(item => item.tags?.[name]).filter(value => typeof value === "string")])];
          setPage(old => {
            const items = append ? [...old.items] : [];
            for (const item of result.items) {
              const at = items.findIndex(row => kind === "avatar" ? row.groupId === item.groupId : row.assetId === item.assetId);
              if (at < 0) items.push(item);
              else if (kind === "avatar") {
                const images = new Map(items[at].images.map(image => [image.assetId, image]));
                for (const image of item.images) images.set(image.assetId, image);
                items[at] = { ...item, images: [...images.values()] };
              }
            }
            return { ...old, items, status: "AVAILABLE", nextCursor: result.nextCursor, hasMore: result.hasMore,
              key: entered, source, catalogVersion: builtin ? result.catalogVersion : undefined, total: result.total,
              coverage: result.coverage, filterOptions: builtin ? result.facets : { ...filterChoices.current }, visible: append ? old.visible + 8 : 8 };
          });
        } catch {
          if (id === sequence.current && entered === latest.current.key && latest.current.active) setPage(old => ({ ...(old.key === entered ? old : { items: [], nextCursor: null, hasMore: false, visible: 8 }), key: entered, status: "ERROR", error: true }));
        } finally { clearTimeout(timer); if (request.current === control) request.current = null; }
      };
      React.useEffect(() => {
        sequence.current++; request.current?.abort(); request.current = null; cursors.current.clear(); version.current = null;
        setPage({ key, items: [], status: "IDLE", nextCursor: null, hasMore: false, visible: 8 });
      }, [key]);
      React.useEffect(() => {
        if (active && (builtin || selection) && (page.key !== key || page.status === "IDLE" || page.status === "LOADING")) void load();
        return () => { sequence.current++; request.current?.abort(); request.current = null;
          setPage(old => old.status === "LOADING" ? { ...old, status: old.items.length ? "AVAILABLE" : "IDLE" } : old); };
      }, [active, key]);
      const more = () => {
        if (request.current) return;
        if (page.visible < page.items.length) setPage(old => ({ ...old, visible: old.visible + 8 }));
        else if (page.hasMore) void load(true);
      };
      const currentPage = page.key === key ? page : { key, items: [], status: "IDLE", nextCursor: null, hasMore: false, visible: 8 };
      return { query, setQuery, filters, setFilters, filterNames, page: currentPage, more, retry: () => load(currentPage.items.length > 0) };
    }
    Object.assign(zh, { filledPending: '填写状态待检查', impactInspect: '查看更换影响', impactRoles: '关联角色', impactPlans: '关联方案草稿', impactUnknown: '未知', impactUnavailable: '影响范围暂不可用，请重新读取后再核对。', impactScope: '仅统计当前会员的角色库和生成方案草稿；既有任务快照保持不变。', impactTargetUnavailable: '所选角色已不可用，请重新读取影响清单。', CREDENTIAL_CHANGE_REQUIRES_RECHECK: '更换凭据后需重新检查', CREDENTIAL_REFERENCE_CHANGED: '凭据引用已变化', PROVIDER_BINDING_CHANGED: '提供商绑定已变化', PROVIDER_REMOVED: '提供商已移除', PROVIDER_IMPACT_UNAVAILABLE: '提供商影响尚未确认' });
    Object.assign(en, { filledPending: 'Filled state not checked', impactInspect: 'Inspect key-change impact', impactRoles: 'Related roles', impactPlans: 'Related plan drafts', impactUnknown: 'Unknown', impactUnavailable: 'Impact is unavailable. Read it again before proceeding.', impactScope: 'Only the current member role catalog and generation drafts are counted. Existing task snapshots stay unchanged.', impactTargetUnavailable: 'The selected role is unavailable. Read the impact list again.', CREDENTIAL_CHANGE_REQUIRES_RECHECK: 'Recheck after changing credentials', CREDENTIAL_REFERENCE_CHANGED: 'Credential reference changed', PROVIDER_BINDING_CHANGED: 'Provider binding changed', PROVIDER_REMOVED: 'Provider removed', PROVIDER_IMPACT_UNAVAILABLE: 'Provider impact is unconfirmed' });

    /** Read-only validation of this exact draft; never a save or invocation receipt. */
    function RoleReadiness({ draft, revision, roleId, active, busy, unknown, t }) {
      const [check, setCheck] = React.useState(null);
      const request = React.useRef(null);
      React.useEffect(() => {
        setCheck(null);
        return () => { request.current?.abort(); request.current = null; };
      }, [draft, revision, roleId, active, unknown]);
      const current = active && !unknown && check?.draft === draft && check?.revision === revision && check?.roleId === roleId ? check : null;
      const inspect = async () => {
        if (!active || busy || unknown || request.current || !revision) return;
        const control = new AbortController(); request.current = control;
        const captured = { draft, revision, roleId };
        setCheck({ ...captured, status: 'checking' });
        const timer = setTimeout(() => control.abort(), 15000);
        try {
          const response = await fetch(ROUTE + '?view=inspect', { method: 'POST', credentials: 'same-origin',
            headers: { 'content-type': 'application/json' }, signal: control.signal,
            body: JSON.stringify({ expectedRevision: revision, action: roleId ? 'updateCharacter' : 'createCharacter',
              ...(roleId ? { id: roleId } : {}), character: rolePayload(draft) }) });
          const body = await response.json(), readiness = body.readiness;
          if (!response.ok || body.ok !== true || body.saved !== false || body.revision !== revision
            || !['complete','incomplete'].includes(readiness?.filled?.state)
            || !['ready','blocked'].includes(readiness?.local?.state) || readiness?.verified?.state !== 'unverified'
            || !['filled','local','verified'].every(key => Array.isArray(readiness[key].reasons) && readiness[key].reasons.every(value => typeof value === 'string')))
            throw new Error('READINESS_UNAVAILABLE');
          if (!control.signal.aborted && request.current === control) setCheck({ ...captured, status: 'ready', readiness });
        } catch { if (request.current === control) setCheck({ ...captured, status: 'error' }); }
        finally { clearTimeout(timer); if (request.current === control) request.current = null; }
      };
      return h('div', null,
        current?.readiness ? h('ul', { 'aria-label': t('readinessLevels') },
          h('li', null, t(current.readiness.filled.state === 'complete' ? 'filled' : 'notFilled')),
          h('li', null, t(current.readiness.local.state === 'ready' ? 'publicLocalReady' : 'publicLocalBlocked')),
          h('li', null, t('callUnverified'))) : null,
        current?.readiness ? h('ul', null, [...current.readiness.filled.reasons, ...current.readiness.local.reasons].map((reason, index) => h('li', { key: index }, reason))) : null,
        current?.status === 'error' ? h('p', { role: 'alert' }, t('inspectRoleFailed')) : null,
        h('button', { type: 'button', className: 'bs-button bs-button-secondary', disabled: !active || busy || unknown || current?.status === 'checking', onClick: inspect },
          t(current?.status === 'checking' ? 'inspectRoleBusy' : 'inspectRole')));
    }

    function PublicRoleWizard({ draft, setDraft, revision, active, busy, unknown, dirty, onSave, onReadback, onCancel, openSection, videoConfig, t }) {
      const [source, setSource] = React.useState(BUILTIN_SOURCE);
      const builtin = source === BUILTIN_SOURCE;
      const [step, setStep] = React.useState(0), [config, setConfig] = React.useState(null), [configError, setConfigError] = React.useState(false);
      const [configRetry, setConfigRetry] = React.useState(0);
      const [avatar, setAvatar] = React.useState(null), [voice, setVoice] = React.useState(null);
      const [catalogPages, setCatalogPages] = React.useState({}), [imagePages, setImagePages] = React.useState({ key: null, pages: {} });
      const [playing, setPlaying] = React.useState(null), [audioError, setAudioError] = React.useState(false), [durations, setDurations] = React.useState({});
      const audio = React.useRef(null), audioRequest = React.useRef(null), playSequence = React.useRef(0), audioUrl = React.useRef(null);
      const root = React.useRef(null), scroll = React.useRef(null), positions = React.useRef([0, 0]);
      const selection = draft.providerSelection;
      const avatars = usePublicPage("avatar", selection, active && step === 0, source);
      const voices = usePublicPage("audio", selection, active && step === 1, source);
      const playContext = React.useRef(null);
      playContext.current = publicKey([active, source, builtin ? voices.page.catalogVersion : selection]);
      const stop = () => {
        playSequence.current++; audioRequest.current?.abort(); audioRequest.current = null;
        if (audio.current) { audio.current.pause(); audio.current.removeAttribute("src"); audio.current.load(); }
        if (audioUrl.current) URL.revokeObjectURL(audioUrl.current); audioUrl.current = null;
        setPlaying(null);
      };
      const refreshConfig = async signal => {
        setConfigError(false); setConfig(null);
        try {
          const result = await publicRead("public-config", undefined, signal);
          if (signal.aborted) return;
          setConfig(result);
          const chosen = result.providers.find(item => item.configId === result.defaultConfigId);
          if (chosen?.configured) setDraft(old => old.providerSelection ? old : { ...old,
            arkProviderConfigId: chosen.configId, arkProviderCredentialRef: chosen.credentialRef,
            providerSelection: { ...publicBinding(chosen), scope: chosen.scope } });
        } catch { if (!signal.aborted) setConfigError(true); }
      };
      React.useEffect(() => {
        if (!active || builtin) return;
        const control = new AbortController(), timer = setTimeout(() => { setConfigError(true); control.abort(); }, 15000);
        void refreshConfig(control.signal).finally(() => clearTimeout(timer));
        return () => { clearTimeout(timer); control.abort(); };
      }, [active, builtin, configRetry]);
      React.useEffect(() => { stop(); return stop; }, [active, step, source, publicKey(selection), voices.page.catalogVersion]);
      React.useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = positions.current[step] ?? 0; }, [step]);
      const play = async item => {
        const wasPlaying = playing === item.assetId; stop(); setAudioError(false);
        if (wasPlaying || !active || busy || unknown || (builtin ? item.status !== "AVAILABLE" || !builtinVersion(item.catalogVersion ?? voices.page.catalogVersion) : !selection || item.status !== "ACTIVE")) return;
        const control = new AbortController(); audioRequest.current = control;
        const id = playSequence.current, timer = setTimeout(() => { control.abort(); if (id === playSequence.current) { stop(); setAudioError(true); } }, 15000);
        const entered = playContext.current;
        const input = { kind: "audio", assetId: item.assetId, usage: "audio",
          ...(builtin ? { catalogVersion: item.catalogVersion ?? voices.page.catalogVersion } : { binding: publicBinding(selection), scope: selection.scope }) };
        try {
          const result = await publicRead(builtin ? "builtin-preview" : "public-preview", input, control.signal);
          if (control.signal.aborted || id !== playSequence.current || entered !== playContext.current) return;
          const url = builtin ? safeBuiltinPreview(result, input) : safePreview(result, input);
          if (builtin) audioUrl.current = url;
          if (!url || !audio.current) throw new Error("PREVIEW_UNAVAILABLE");
          audio.current.src = url; audio.current.dataset.assetId = item.assetId;
          await audio.current.play();
          if (id === playSequence.current && !control.signal.aborted) setPlaying(item.assetId);
        } catch { if (id === playSequence.current) { stop(); setAudioError(true); } }
        finally { clearTimeout(timer); if (audioRequest.current === control) audioRequest.current = null; }
      };
      const chosenProvider = config?.providers.find(item => item.configId === selection?.configId);
      const currentBinding = !configError && chosenProvider?.configured && publicKey({ ...publicBinding(chosenProvider), scope: chosenProvider.scope }) === publicKey(selection);
      const tags = draft.personalityTags ?? [];
      const tagsValid = !(draft.personalityTagInput ?? "").trim() && tags.length <= 8 && tags.every(tag => tag.length > 0 && Array.from(tag).length <= 24) && new Set(tags).size === tags.length;
      const notesValid = roleTextLength(draft.usageNotes ?? "") <= 200;
      const assets = builtin ? draft.builtinAssets : draft.publicAssets;
      const valid = !!draft.name.trim() && !!assets?.avatar && !!assets?.voice && tagsValid && notesValid
        && (builtin ? builtinVersion(assets.catalogVersion) && assets.avatar.catalogVersion === assets.catalogVersion
          && assets.voice.catalogVersion === assets.catalogVersion : currentBinding);
      const button = (label, onClick, disabled = false, primary = false) => h("button", { type: "button", className: 'bs-button ' + (primary ? 'bs-button-primary' : 'bs-button-secondary'), onClick, disabled }, label);
      const patch = change => setDraft(old => ({ ...old, ...change }));
      const image = (reference, catalogVersion) => h(PublicImage, { reference, selection, source, catalogVersion, active, t });
      const duration = item => {
        const seconds = item.durationSeconds ?? durations[item.assetId];
        return Number.isFinite(seconds) && seconds >= 0 ? seconds.toFixed(1) + "s" : t("publicDurationUnknown");
      };
      const page = step === 0 ? avatars : voices;
      const pageKey = page.page.key;
      const requestedPage = catalogPages[step]?.key === pageKey ? catalogPages[step].page : 0;
      const pageNumber = page.page.hasMore || page.page.status === "LOADING" ? requestedPage
        : Math.min(requestedPage, Math.max(0, Math.ceil(page.page.items.length / 24) - 1));
      const fillingPage = page.page.hasMore && page.page.items.length < (pageNumber + 1) * 24;
      React.useEffect(() => {
        if (active && step < 2 && fillingPage && page.page.status === "AVAILABLE") page.more();
      }, [active, step, fillingPage, page.page]);
      const changePage = next => {
        stop(); positions.current[step] = 0;
        if (scroll.current) scroll.current.scrollTop = 0;
        setCatalogPages(old => ({ ...old, [step]: { key: pageKey, page: next } }));
      };
      const versionMismatch = builtin && assets?.catalogVersion && page.page.catalogVersion && assets.catalogVersion !== page.page.catalogVersion;
      const clearAssets = () => {
        setAvatar(null); setVoice(null); setStep(0); positions.current = [0, 0]; stop();
        patch({ builtinAssets: undefined, publicAssets: {}, arkPersonId: "", arkVoiceId: "" });
      };
      const chooseSource = next => {
        if (busy || unknown || next === source || ![BUILTIN_SOURCE, "REMOTE"].includes(next)) return;
        if ((assets?.avatar || assets?.voice) && !window.confirm(t("publicRebindConfirm"))) return;
        clearAssets(); setSource(next);
      };
      const chooseProvider = id => {
        const item = config.providers.find(row => row.configId === id);
        if (!item?.configured || busy || unknown) return;
        if ((avatar || voice) && !window.confirm(t("publicRebindConfirm"))) return;
        setAvatar(null); setVoice(null); positions.current = [0, 0]; stop();
        patch({ publicAssets: {}, arkPersonId: "", arkVoiceId: "", arkProviderConfigId: item.configId, arkProviderCredentialRef: item.credentialRef,
          providerSelection: { ...publicBinding(item), scope: item.scope } });
      };
      const renderCard = item => {
        const selectable = !busy && !unknown && !versionMismatch && item.status === (builtin ? "AVAILABLE" : "ACTIVE");
        const imagePage = imagePages.key === pageKey ? imagePages.pages[item.groupId] ?? 0 : 0;
        const changeImages = next => setImagePages(old => ({ key: pageKey, pages: { ...(old.key === pageKey ? old.pages : {}), [item.groupId]: next } }));
        if (step === 0) return h("article", { className: 'bs-public-card' + (assets?.avatar?.groupId === item.groupId ? ' is-selected' : ''), key: item.groupId, "data-public-card": item.groupId },
          h("div", { className: "bs-public-images", key: imagePage }, item.images.slice(imagePage * 24, (imagePage + 1) * 24).map(asset => h("button", { type: "button", key: asset.assetId,
            className: 'bs-public-image' + (assets?.avatar?.assetId === asset.assetId ? ' is-selected' : ''),
            disabled: !selectable || asset.status !== (builtin ? "AVAILABLE" : "ACTIVE"), "aria-label": item.name + ' · ' + asset.assetId,
            "aria-pressed": assets?.avatar?.assetId === asset.assetId,
            onClick: () => {
              const catalogVersion = page.page.catalogVersion;
              setAvatar({ ...item, selectedImage: asset, ...(builtin ? { catalogVersion } : {}) });
              patch(builtin ? { name: draft.name || item.name, builtinAssets: { ...draft.builtinAssets, source: BUILTIN_SOURCE, catalogVersion,
                avatar: { groupId: item.groupId, assetId: asset.assetId, previewRef: asset.previewRef, catalogVersion } } }
                : { name: draft.name || item.name, arkPersonId: asset.assetId,
                  publicAssets: { ...draft.publicAssets, avatar: { groupId: item.groupId, assetId: asset.assetId } } });
            } }, image(asset.previewRef, page.page.catalogVersion)))),
          h("strong", null, item.name), h("p", null, [item.tags?.[builtin ? "country" : "nationality"], item.tags?.age, item.tags?.gender].filter(Boolean).join(" · ")),
          item.images.length > 1 ? h("small", null, t("publicMultipleImages") + ' ' + item.images.length) : null,
          item.images.length > 24 ? h("nav", { className: "bs-resource-actions", "aria-label": item.name + ' · ' + t("publicMultipleImages") },
            button(t("resourcePreviousImages"), () => changeImages(imagePage - 1), imagePage === 0),
            h("span", { role: "status" }, (imagePage + 1) + "/" + Math.ceil(item.images.length / 24)),
            button(t("resourceNextImages"), () => changeImages(imagePage + 1), (imagePage + 1) * 24 >= item.images.length)) : null);
        return h("article", { className: 'bs-public-card bs-public-voice' + (assets?.voice?.assetId === item.assetId ? ' is-selected' : ''), key: item.assetId, "data-public-card": item.assetId },
          button(playing === item.assetId ? t("publicPause") : t("publicListen"), () => { void play(item); }, !selectable),
          h("div", { className: "bs-public-audio-portrait" }, image(item.officialImage, page.page.catalogVersion)), h("strong", null, item.name), h("p", null, duration(item)),
          h("button", { type: "button", className: "bs-button bs-button-secondary", "aria-pressed": assets?.voice?.assetId === item.assetId,
            onClick: () => {
            const catalogVersion = page.page.catalogVersion;
            stop(); setVoice({ ...item, ...(builtin ? { catalogVersion } : {}) });
            patch(builtin ? { builtinAssets: { ...draft.builtinAssets, source: BUILTIN_SOURCE, catalogVersion,
              voice: { assetId: item.assetId, previewRef: item.previewRef, officialImage: item.officialImage, catalogVersion } } }
              : { arkVoiceId: item.assetId, publicAssets: { ...draft.publicAssets, voice: { assetId: item.assetId } } });
          }, disabled: !selectable }, assets?.voice?.assetId === item.assetId ? t("publicSelected") : t("publicSelect")));
      };
      return h("section", { ref: root, className: "bs-public-wizard", "aria-label": t("createRole"), "aria-busy": busy },
        h("header", null, h("h3", null, t("createRole")), h("p", null, builtin ? t("publicBuiltinSource") : t("publicDefault") + ': ' + (chosenProvider?.name ?? t("publicNoDefault")))),
        h(RoleVideoModel, { catalog: videoConfig, binding: builtin ? null : draft, disabled: busy || unknown, openSection, t }),
        h("ol", { className: "bs-public-steps", "aria-label": t("publicSteps") }, ["publicAvatar", "publicVoice", "publicInfo", "saveRole"].map((key, at) =>
          h("li", { key, "aria-current": at === step ? "step" : undefined }, h("span", null, at + 1), t(key)))),
        h("div", { ref: scroll, className: "bs-role-scroll", onScroll: event => {
          const node = event.currentTarget; positions.current[step] = node.scrollTop;
        } },
        !builtin && !selection ? h("div", { className: "bs-page-error", role: "status" }, t(configError ? "publicConfigError" : "publicNoDefault"),
          config?.providers.length ? h("select", { "aria-label": t("videoAssetProvider"), value: "", onChange: event => chooseProvider(event.target.value) },
            h("option", { value: "", disabled: true }, t("publicChooseConfig")), config.providers.map(item => h("option", { key: item.configId, value: item.configId, disabled: !item.configured }, item.name))) : null,
          button(t("publicRefreshConfig"), () => setConfigRetry(value => value + 1), busy || unknown),
          button(t("openModels"), () => openSection("models"))) : !builtin && !currentBinding ? h("p", { role: "alert" }, t(configError ? "publicConfigError" : "publicBindingChanged")) : null,
        !builtin && selection ? h("details", null, h("summary", null, t("publicRebind")),
          h("select", { "aria-label": t("publicRebind"), value: "", disabled: busy || unknown,
            onChange: event => chooseProvider(event.target.value) }, h("option", { value: "", disabled: true }, t("publicChooseConfig")),
            (config?.providers ?? []).map(item => h("option", { key: item.configId, value: item.configId, disabled: !item.configured }, item.name))),
          button(t("publicRefreshConfig"), () => setConfigRetry(value => value + 1), busy || unknown)) : null,
        h("audio", { ref: audio, preload: "none", onEnded: stop, onError: () => { stop(); setAudioError(true); }, onLoadedMetadata: () => {
          const node = audio.current;
          if (node && Number.isFinite(node.duration)) setDurations(old => ({ ...old, [node.dataset.assetId]: node.duration }));
        } }),
        audioError ? h("p", { role: "alert" }, t("publicAudioError")) : null,
        step < 2 ? h(React.Fragment, null,
          h("h4", null, t(step === 0 ? "publicAvatar" : "publicVoice")),
          h("div", { className: "bs-public-search" },
            h("select", { className: "bs-input", "aria-label": t("publicSource"), value: source, disabled: busy || unknown,
              onChange: event => chooseSource(event.target.value) },
              h("option", { value: BUILTIN_SOURCE }, t("publicBuiltinSource")), h("option", { value: "REMOTE" }, t("publicRemoteSource"))),
            h("input", { className: "bs-input", type: "search", value: page.query, maxLength: 200,
            placeholder: t(step === 0 ? "publicAvatarSearch" : "publicVoiceSearch"), "aria-label": t(step === 0 ? "publicAvatarSearch" : "publicVoiceSearch"),
            onChange: event => { positions.current[step] = 0; page.setQuery(event.target.value); } }),
            step === 0 ? h("div", { className: "bs-public-filters" }, page.filterNames.map(key => field(t('publicFilter_' + key),
              h("select", { value: page.filters[key] ?? "", onChange: event => { positions.current[0] = 0; page.setFilters(old => ({ ...old, [key]: event.target.value || null })); } },
                h("option", { value: "" }, t("publicAll")), [...new Set([...(page.page.filterOptions?.[key] ?? []), page.filters[key]].filter(Boolean))].map(value => h("option", { key: value, value }, value))))),
              button(t("publicClearFilters"), () => { positions.current[0] = 0; page.setFilters(Object.fromEntries(page.filterNames.map(key => [key, null]))); })) : null),
          versionMismatch ? h("p", { role: "alert" }, t("publicBuiltinCatalogChanged"), button(t("publicReselect"), () => {
            if (window.confirm(t("publicRebindConfirm"))) clearAssets();
          }, busy || unknown)) : null,
          h("div", { className: "bs-public-scroll" }, h("div", { className: "bs-public-grid" }, page.page.items.slice(pageNumber * 24, (pageNumber + 1) * 24).map(renderCard)),
            page.page.status === "LOADING" ? h("p", { role: "status" }, t("loading")) : null,
            page.page.status === "UNAVAILABLE" ? h("p", { role: "status" }, t("publicUnavailable")) : null,
            page.page.status === "ERROR" ? h("div", { role: "alert" }, t("publicLoadFailed"), button(t("publicRetry"), page.retry)) : null,
            page.page.status === "AVAILABLE" && page.page.items.length ? h("p", { role: "status" }, t("publicLoaded") + ": " + page.page.items.length
              + (builtin ? "/" + page.page.total : "") + " · " + t(builtin ? "publicBuiltinSubset" : page.page.coverage?.state === "COMPLETE" ? "publicCoverageComplete" : "publicCoveragePartial")) : null,
            page.page.status === "AVAILABLE" && !page.page.items.length ? h("p", null, t("publicEmpty")) : null,
            page.page.items.length > 24 || page.page.hasMore ? h("nav", { className: "bs-resource-actions", "aria-label": t("publicCatalogPages") },
              button(t("publicPreviousPage"), () => changePage(pageNumber - 1), pageNumber === 0 || page.page.status === "LOADING"),
              h("span", { role: "status" }, (pageNumber + 1) + (builtin ? "/" + Math.max(1, Math.ceil(page.page.total / 24)) : "")),
              button(t("resourceNextPage"), () => changePage(pageNumber + 1), page.page.status === "LOADING" || fillingPage
                || (pageNumber + 1) * 24 >= page.page.items.length && !page.page.hasMore)) : null))
          : h("div", { className: "bs-public-info" }, h("div", null,
            field(t("name"), h("input", { className: "bs-input", value: draft.name, maxLength: 64, disabled: busy || unknown, onChange: event => patch({ name: event.target.value }) })),
            field(t("description"), h("textarea", { className: "bs-textarea", value: draft.description, maxLength: 500, disabled: busy || unknown, onChange: event => patch({ description: event.target.value }) })),
            h(RoleTags, { draft, setDraft, disabled: busy || unknown, t }),
            field(t("publicNotes"), h("textarea", { className: "bs-textarea", value: draft.usageNotes ?? "", disabled: busy || unknown,
              "aria-invalid": !notesValid, onChange: event => patch({ usageNotes: event.target.value }) })),
            h("small", null, roleTextLength(draft.usageNotes ?? "") + "/200"),
            !builtin ? field(t("doubaoVoiceId"), h("input", { className: "bs-input", value: draft.doubaoVoiceId, disabled: busy || unknown, onChange: event => patch({ doubaoVoiceId: event.target.value }) })) : null),
            h("aside", { className: "bs-public-summary" }, h("h4", null, t("publicBeforeSave")), image(avatar?.selectedImage?.previewRef, avatar?.catalogVersion),
              !builtin ? h("p", null, chosenProvider?.name) : null, h("p", null, avatar?.name), h("p", null, voice?.name),
              !builtin ? h(RoleReadiness, { draft, revision, active, busy, unknown, t }) : null)),
        unknown ? h("div", { role: "alert" }, t("publicSaveUnknown"), button(t("publicReadOperation"), onReadback, busy)) : null),
        h("footer", { className: "bs-public-footer" },
          h("div", { className: "bs-public-selection" },
            (step === 0 ? avatar?.selectedImage?.previewRef : voice?.officialImage) ? h("span", { className: "bs-public-selected-thumb" }, image(step === 0 ? avatar.selectedImage.previewRef : voice.officialImage, step === 0 ? avatar?.catalogVersion : voice?.catalogVersion)) : null,
            step === 0 ? avatar?.name ?? t("publicNoneSelected") : voice?.name ?? t("publicNoneSelected"),
            h("small", null, step === 0 ? assets?.avatar?.assetId : assets?.voice?.assetId),
            step === 1 && voice ? button(t("publicListen"), () => { void play(voice); }, busy || unknown) : null),
          h("div", { className: "bs-actions-right" },
          button(t("cancel"), onCancel, busy || unknown),
          step > 0 ? button(t("publicPrevious"), () => { stop(); setStep(step - 1); }, busy || unknown) : null,
          step < 2 ? button(t(step === 0 ? "publicNextVoice" : "publicNextInfo"), () => { stop(); setStep(step + 1); },
            busy || unknown || versionMismatch || (!builtin && !currentBinding) || !(step === 0 ? assets?.avatar : assets?.voice)
              || (builtin && step === 1 && (!assets?.avatar || assets.avatar.catalogVersion !== assets.voice?.catalogVersion)), true)
            : button(t("saveRole"), onSave, busy || unknown || !valid, true))));
    }

    const ROLE_AI_ROUTE = ROUTE + '/ai';
    const ROLE_AI_TARGET = 'baishang-role-ai';
    const roleObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const roleUUID = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
    const roleRevision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
    const roleJSON = raw => { try { return JSON.parse(raw); } catch { return null; } };
    // Fold actual dispatched tool events through the existing Conversation assembler.
    // This remains active when individual tool cards are not mounted.
    function roleAIEvent(state, event) {
      const data = event.data;
      if (event.type === 'tool/call' && data?.name === 'character_settings') {
        const request = roleJSON(data.arguments)?.request;
        return roleObject(request) && roleUUID(request.bindingId) ? { callId: String(data.callId), request, seq: event.seq } : null;
      }
      if (event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
        if (data?.name !== 'character_settings' || !roleObject(data.arguments?.request) || !roleUUID(data.arguments.request.bindingId)) return state;
        return { callId: String(data.subCallId), request: data.arguments.request, seq: event.seq,
          ...(event.type === 'tool/ptc-dispatch' ? { result: data.isError === true || data.error ? null : roleJSON((data.content ?? []).filter(row => row.type === 'text').map(row => row.text).join('\n')) } : {}) };
      }
      if (event.type === 'tool/result' && state && String(data?.message?.source?.callId) === state.callId)
        return { ...state, seq: event.seq, result: data.message.isError === true || data.error ? null : roleJSON((data.message.content ?? []).filter(row => row.type === 'text').map(row => row.text).join('\n')) };
      return state;
    }
    const roleAIDefinition = {
      kind: ROLE_AI_TARGET, target: ROLE_AI_TARGET,
      match(event) {
        if (event.type === 'tool/call' && event.data?.name === 'character_settings') return { id: String(event.data.callId), role: 'start' };
        if (event.type === 'tool/result' && event.data?.message?.source?.callId) return { id: String(event.data.message.source.callId), role: 'update' };
        if (['tool/ptc-dispatch-start', 'tool/ptc-dispatch'].includes(event.type) && event.data?.name === 'character_settings')
          return { id: String(event.data.subCallId), role: 'start' };
        return null;
      },
      start: (_context, match) => roleAIEvent(null, match.event),
      update: (context, match) => roleAIEvent(context.state, match.event),
      buildViewNode: context => context.state ? { key: context.key, kind: ROLE_AI_TARGET, id: context.id, target: ROLE_AI_TARGET, data: context.state } : null,
    };
    const roleAIView = {
      target: ROLE_AI_TARGET, isActive: () => false,
      create() {
        let values = new Map();
        const apply = nodes => {
          values = new Map(values);
          for (const node of nodes) {
            const key = node.data.request.bindingId, calls = new Map(values.get(key) ?? []);
            calls.set(node.data.callId, node.data); values.set(key, calls);
          }
          return values;
        };
        return { empty: values, replace({ nodes }) { values = new Map(); return apply(nodes); }, apply({ upserts }) { return apply(upserts); } };
      },
    };
    Object.assign(zh, {
      roleAIFields: 'AI 可修改名称、角色定位、性格标签和使用说明；图片与声音仍在原控件中修改。绑定不会发送消息或保存。',
      roleAIUnsaved: '请先保存角色，再使用 AI 修改。', roleAIDirty: '请先保存或取消当前手动修改。',
      roleAIBinding: '正在绑定当前角色与会话…', roleAIReady: '已绑定当前角色；在下方会话中输入修改要求。',
      roleAIUnknown: '保存结果尚未确认，请核对原操作；不会自动重写或重新绑定。',
      roleAIReading: '正在核对原保存操作…', roleAIConfirmed: '原保存操作已确认。',
      roleAIBlocked: '另一项角色编辑结果尚未确认，当前不能开始新的 AI 编辑。请返回原角色核对；会员已切换时需在原会员下恢复核对。',
      roleAIRunning: '当前会话仍在处理，请等待结束后再打开角色 AI。',
      roleAICurrentChanged: '当前角色库已发生后续变化，当前版本不再是该次保存版本。',
      roleAICurrent: '当前角色仍是已确认保存的版本。', roleAICurrentUnknown: '当前版本是否仍为该次保存内容尚未确认。',
      roleAIDeleted: '原保存已确认，但当前角色已不存在。', roleAIChanged: '角色库已变化，已读取当前内容；请重新选择修改。',
      roleAIClosing: '正在解除原角色绑定…', roleAIBindUnknown: '绑定结果尚未确认，原会话输入已暂时受阻；不会自动重新绑定。',
      roleAIReleaseUnknown: '解除绑定尚未确认，原会话输入仍受阻。', roleAIRetryRelease: '核对并解除原绑定',
      roleAIClose: '关闭角色 AI', roleAINext: '继续修改当前版本',
    });
    Object.assign(en, {
      roleAIFields: 'AI can edit the name, description, personality tags and usage notes. Use the original controls for images and voices. Binding sends no prompt and saves nothing.',
      roleAIUnsaved: 'Save the role before editing with AI.', roleAIDirty: 'Save or cancel the current manual changes first.',
      roleAIBinding: 'Binding this role to the current conversation…', roleAIReady: 'Role bound. Enter your edits in the conversation below.',
      roleAIUnknown: 'Save outcome unknown. Read the original operation; no automatic rewrite or rebind.',
      roleAIReading: 'Reading the original save operation…', roleAIConfirmed: 'Original save confirmed.',
      roleAIBlocked: 'Another role edit is unconfirmed. Return to the original role to reconcile it before starting a new AI edit; recovery after a member switch requires the original member.',
      roleAIRunning: 'This conversation is still running. Wait for it to finish before opening role AI.',
      roleAICurrentChanged: 'The catalog changed after this save; the current revision differs.',
      roleAICurrent: 'The current role still matches that saved revision.', roleAICurrentUnknown: 'Whether the current revision still matches that save is unconfirmed.',
      roleAIDeleted: 'The original save is confirmed, but the current role no longer exists.', roleAIChanged: 'The role catalog changed. Current content was read; choose to edit again.',
      roleAIClosing: 'Releasing the original role binding…', roleAIBindUnknown: 'Binding outcome unknown. The original conversation input is blocked; no automatic rebind.',
      roleAIReleaseUnknown: 'Release is unconfirmed. The original conversation input remains blocked.', roleAIRetryRelease: 'Release the original binding',
      roleAIClose: 'Close role AI', roleAINext: 'Edit the current revision again',
    });
    function createRoleAI(ctx) {
      const state = createSnapshotStore({ capable: false, phase: 'closed' });
      let services, ticket, scope, attempt;
      const owner = () => {
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        return access.allowed && access.ownerKey ? publicKey([access.ownerKey, access.generation]) : null;
      };
      const currentSession = () => services?.sessions.list.getSnapshot().ids.find(id =>
        (services.sessions.retainInfo(id).getSnapshot().retainedBy.mainView ?? 0) > 0);
      const visible = value => { if (value.owner === owner()) state.set({ capable: !!services, ...value }); };
      const publish = (current, values) => { if (ticket === current) visible({ ...state.getSnapshot(), owner: current.owner, roleId: current.roleId, ...values }); };
      const owns = current => !!current.owner && current.owner === owner();
      const bindingCurrent = current => {
        try { return !current.reference || services?.sessions.binding(current.sessionId) === current.reference.binding; } catch { return false; }
      };
      const sessionBusy = current => bindingCurrent(current) && current.reference &&
        (current.reference.binding.session.getSnapshot().running || services.uiConversation.binding(current.reference.binding).openTurn.getSnapshot() !== undefined);
      const wanted = current => bindingCurrent(current) && ticket === current && !current.closed && owns(current)
        && scope?.active && !scope.dirty && scope.roleId === current.roleId && scope.revision === current.revision;
      const block = current => {
        if (!current.sessionId || !services || !owns(current)) return false;
        if (!current.block) {
          const store = services.conversation.blocks.storeFor(current.sessionId);
          const mine = { reason: ctx.locale.bind(NAMESPACE)('roleAIUnknown') };
          current.block = mine; current.blockStore = store;
          let restoring = false;
          const restore = () => {
            if (restoring || current.block !== mine || !owns(current) || store.getSnapshot() !== undefined) return;
            // A different owner keeps the slot. Reclaim only an empty slot while our barrier is live.
            restoring = true;
            try { store.set(mine); } finally { restoring = false; }
          };
          current.stopBlock = store.subscribe(restore);
          restore();
        }
        return !!current.block && current.blockStore?.getSnapshot() === current.block;
      };
      const unblock = current => {
        const mine = current.block, store = current.blockStore;
        // Retire before clearing: store notifications are synchronous and may reenter this lifecycle.
        current.block = null; current.blockStore = null;
        current.stopBlock?.(); current.stopBlock = null;
        if (mine && store?.getSnapshot() === mine) store.set(undefined);
      };
      const post = async body => {
        const response = await fetch(ROLE_AI_ROUTE, { method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
        if ([404, 405, 501].includes(response.status)) {
          const error = new Error('ROLE_AI_UNAVAILABLE'); error.definitive = true; throw error;
        }
        const result = await response.json();
        if (!response.ok || result.ok !== true) {
          const error = new Error(result.error?.code ?? 'ROLE_AI_UNAVAILABLE');
          error.definitive = result.ok === false && typeof result.error?.code === 'string';
          throw error;
        }
        return result;
      };
      const disposeReference = current => {
        current.stopProjection?.(); current.stopProjection = null;
        current.reference?.release(); current.reference = null;
      };
      const release = async current => {
        if (!current.bindingId) return;
        if (current.released) { unblock(current); if (attempt?.confirmed) disposeReference(current); return; }
        if (!owns(current)) { unblock(current); disposeReference(current); return; }
        if (current.releasing) return current.releasing;
        block(current);
        current.releasing = (async () => {
          const releaseUnknown = () => publish(current, { phase: attempt?.ticket === current
            ? attempt.confirmed ? 'confirmed' : 'unknown' : 'releaseUnknown', releaseUnconfirmed: true, reference: null });
          const timer = setTimeout(releaseUnknown, 15000);
          try {
            const response = await post({ action: 'release', sessionId: current.sessionId, bindingId: current.bindingId });
            if (typeof response.released !== 'boolean') throw new Error('RELEASE_UNKNOWN');
            current.released = true; publish(current, { releaseUnconfirmed: false }); unblock(current);
            // Keep the original projection until the next explicit bind. Tool dispatch can arrive after close.
            if (!current.stopProjection || attempt?.confirmed) disposeReference(current);
            if (!attempt || attempt.ticket !== current) publish(current, { phase: 'closed', reference: null });
          } catch {
            releaseUnknown();
          } finally { clearTimeout(timer); current.releasing = null; }
        })();
        return current.releasing;
      };
      const close = async () => {
        const current = ticket;
        if (!current) return;
        current.closed = true; current.control.abort();
        publish(current, { phase: attempt?.ticket === current ? state.getSnapshot().phase : current.bindingId ? 'closing' : current.sent ? 'bindUnknown' : 'closed', reference: null });
        if (current.bindingId) await release(current);
        else if (!current.sent) { unblock(current); disposeReference(current); }
        // A sent bind is deliberately drained; its eventual ID must be released.
      };
      const readCatalog = async (current, operationId) => {
        const control = new AbortController();
        const stopOwner = ctx.uiWorkspace.directoryAccess.subscribe(() => { if (!owns(current)) control.abort(); });
        const timer = setTimeout(() => control.abort(), 15000);
        try {
          if (!owns(current)) throw new Error('MEMBER_CHANGED');
          const response = await fetch(ROUTE + (operationId ? '?' + new URLSearchParams({ operationId }) : ''), {
            credentials: 'same-origin', cache: 'no-store',
            signal: operationId ? control.signal : AbortSignal.any([control.signal, current.control.signal]) });
          const body = await response.json();
          if (control.signal.aborted || !owns(current)) throw new Error('READ_CANCELLED');
          if (!response.ok || body.ok !== true || !roleRevision(body.revision) || !Array.isArray(body.config?.characters)) throw new Error('CATALOG_UNAVAILABLE');
          return body;
        } finally { clearTimeout(timer); stopOwner(); }
      };
      const reconcile = async () => {
        const pending = attempt;
        if (!pending || pending.reading || !owns(pending.ticket)) return;
        pending.reading = true; const current = pending.ticket;
        publish(current, { phase: 'reading' });
        try {
          const digest = await pending.digest;
          const body = await readCatalog(current, pending.operationId), receipt = body.operation;
          if (attempt !== pending || !owns(current)) return;
          if (receipt?.state !== 'CONFIRMED' || receipt.operationId !== pending.operationId || receipt.action !== 'updateCharacter'
            || receipt.changedId !== current.roleId || receipt.requestDigest !== digest) throw new Error('WRITE_OUTCOME_UNKNOWN');
          pending.confirmed = true;
          const selected = body.config.characters.find(row => row.id === current.roleId);
          publish(current, { phase: 'confirmed', operationId: pending.operationId, catalog: body,
            currentMatchesSavedRevision: pending.savedRevision ? body.revision === pending.savedRevision
              : pending.resultRevision === body.revision ? pending.resultMatches : null,
            roleExists: !!selected, reference: null });
          current.closed = true; await release(current);
        } catch { publish(current, { phase: 'unknown', reference: current.closed ? null : current.reference }); }
        finally { pending.reading = false; }
      };
      const observe = async (current, row) => {
        if (!owns(current) || !bindingCurrent(current) || row.request.bindingId !== current.bindingId) return;
        const request = row.request;
        if (request.action === 'mutate') {
          if (!roleUUID(request.operationId) || request.expectedRevision !== current.revision || !roleObject(request.patch)
            || !Object.keys(request.patch).length || Object.keys(request.patch).some(key => !['name','description','personalityTags','usageNotes'].includes(key))) return;
          const original = { action: 'updateCharacter', expectedRevision: current.revision, id: current.roleId,
            character: { name: current.role.name, description: current.role.description, ...request.patch } };
          const canonical = publicKey(original);
          if (!attempt) {
            const digest = crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)).then(buffer =>
              Array.from(new Uint8Array(buffer)).map(value => value.toString(16).padStart(2, '0')).join(''));
            attempt = { ticket: current, operationId: request.operationId, canonical, digest, confirmed: false };
            block(current);
            publish(current, { phase: 'unknown', operationId: request.operationId, reference: current.closed ? null : current.reference });
          }
          if (attempt.ticket !== current || attempt.operationId !== request.operationId || attempt.canonical !== canonical) return;
        }
        if (!attempt || attempt.ticket !== current || request.operationId !== attempt.operationId || !Object.hasOwn(row, 'result')) return;
        const pending = attempt, result = row.result, digest = await pending.digest;
        if (attempt !== pending || !owns(current)) return;
        if (result?.ok === true && result.bindingId === current.bindingId && result.roleId === current.roleId && result.operation?.state === 'CONFIRMED'
          && result.operation.operationId === pending.operationId && result.operation.action === 'updateCharacter'
          && result.operation.changedId === current.roleId && result.operation.requestDigest === digest && roleRevision(result.revision)) {
          if (result.currentMatchesSavedRevision === true) pending.savedRevision = result.revision;
          pending.resultRevision = result.revision;
          pending.resultMatches = typeof result.currentMatchesSavedRevision === 'boolean' ? result.currentMatchesSavedRevision : null;
          await reconcile();
        } else publish(current, { phase: 'unknown' });
      };
      const api = {
        state,
        setScope(next) {
          scope = next;
          if (ticket && !wanted(ticket)) void close();
        },
        async open() {
          if (!services || !owner() || !scope?.active || scope.dirty || !scope.roleId || !roleRevision(scope.revision)) return;
          if (attempt && !attempt.confirmed) {
            if (owns(attempt.ticket) && scope.roleId === attempt.ticket.roleId) publish(attempt.ticket, { phase: 'unknown' });
            else visible({ owner: owner(), roleId: scope.roleId, phase: 'blocked' });
            return;
          }
          if (ticket && sessionBusy(ticket)) {
            publish(ticket, { phase: 'running' }); return;
          }
          if (ticket && ((ticket.sent && !ticket.bindingId) || (ticket.bindingId && !ticket.released))) {
            await close();
            if (!ticket.released) return;
          }
          if (ticket) disposeReference(ticket);
          attempt = null;
          const current = { roleId: scope.roleId, revision: scope.revision, owner: owner(), control: new AbortController(), closed: false };
          ticket = current; publish(current, { phase: 'binding', reference: null, catalog: null, operationId: null });
          try {
            const catalog = await readCatalog(current);
            if (!wanted(current)) return;
            if (catalog.revision !== current.revision || !catalog.config.characters.some(row => row.id === current.roleId)) {
              publish(current, { phase: 'changed', catalog }); return;
            }
            let id = currentSession();
            if (id === undefined) {
              id = await services.sessions.create();
              if (!wanted(current) || currentSession() !== undefined) return;
              services.workspace.openSession(id);
            }
            current.sessionId = id;
            current.reference = services.sessions.retain(id, { source: 'characterSettings', signal: current.control.signal });
            await current.reference.ready;
            if (!wanted(current) || currentSession() !== id) { disposeReference(current); return; }
            if (sessionBusy(current)) {
              publish(current, { phase: 'running' }); disposeReference(current); return;
            }
            if (!block(current) || !wanted(current) || currentSession() !== id) {
              unblock(current); disposeReference(current);
              publish(current, { phase: 'unavailable', reference: null }); return;
            }
            current.sent = true;
            const timer = setTimeout(() => publish(current, { phase: 'bindUnknown', reference: null }), 15000);
            let result;
            try { result = await post({ action: 'bind', sessionId: id, roleId: current.roleId, expectedRevision: current.revision }); }
            finally { clearTimeout(timer); }
            if (roleUUID(result.bindingId)) current.bindingId = result.bindingId;
            if (!current.bindingId || result.roleId !== current.roleId || result.revision !== current.revision || result.role?.id !== current.roleId || result.editingAvailable !== true)
              throw new Error('BIND_UNKNOWN');
            current.role = result.role;
            if (!wanted(current) || currentSession() !== id) { await release(current); return; }
            const projection = services.uiConversation.binding(current.reference.binding).target(ROLE_AI_TARGET);
            const seen = new WeakSet();
            const inspect = () => {
              const rows = projection.getSnapshot()?.get(current.bindingId);
              for (const row of rows?.values() ?? []) if (!seen.has(row)) { seen.add(row); void observe(current, row); }
            };
            current.stopProjection = projection.subscribe(inspect);
            publish(current, { phase: 'ready', reference: current.reference });
            inspect();
            if (!attempt) unblock(current);
          } catch (error) {
            if (current.bindingId) { current.closed = true; await release(current); }
            else if (error.definitive) { current.sent = false; unblock(current); }
            publish(current, { phase: current.bindingId && !current.released ? 'releaseUnknown'
              : current.sent && !current.released ? 'bindUnknown' : 'unavailable', reference: null });
            if (!current.sent) disposeReference(current);
          }
        },
        close, reconcile,
        retryRelease: () => ticket?.bindingId ? release(ticket) : Promise.resolve(),
        attach(value) {
          services = value; state.set({ capable: true, phase: 'closed' });
          const stops = [
            value.sessions.list.subscribe(() => { if (ticket?.sessionId && (currentSession() !== ticket.sessionId || !bindingCurrent(ticket))) void close(); }),
            value.workspace.directoryAccess.subscribe(() => {
              if (ticket && !owns(ticket)) {
                void close(); unblock(ticket); disposeReference(ticket);
                if (!attempt || attempt.confirmed) { ticket = null; attempt = null; }
                state.set({ capable: true, phase: 'closed' });
              }
            }),
          ];
          return () => { void close(); stops.forEach(stop => stop()); services = null; state.set({ capable: false, phase: 'unavailable' }); };
        },
      };
      return api;
    }

    function RoleChatView(props) { return props.renderSlot('conversation.session', { view: 'chat' }); }
    function RoleConversation({ sessionId, useSession, useConversation, useSessions, renderFactorySlot }) {
      const session = useSession(value => value), conversation = useConversation(value => value);
      const summaryBlank = useSessions(value => value.byId[sessionId]?.blank);
      const active = conversation.activeTargets.size > 0 || (!session.blank && !session.awaitingFirstTurn) || session.running;
      const blank = !active && !session.promptAttempted;
      const settling = blank && session.openState === 'loading' && summaryBlank !== true;
      const hero = blank && (session.openState === 'open' || summaryBlank === true);
      return renderFactorySlot('conversation.content', { variant: 'embedded', phase: settling ? 'settling' : hero ? 'hero' : 'active', hero },
        { slots: { views: RoleChatView } });
    }
    function RoleAIPanel({ ai, state, roleId, revision, active, dirty, busy, onCatalog, renderSlot, SessionProvider, t }) {
      const applied = React.useRef(null);
      React.useLayoutEffect(() => {
        ai.setScope({ roleId, revision, active, dirty });
        return () => { void ai.close(); };
      }, [ai, roleId, revision, active, dirty]);
      React.useEffect(() => {
        if (!state.catalog || state.catalog === applied.current || state.roleId !== roleId || dirty || !active) return;
        applied.current = state.catalog; onCatalog(state.catalog);
      }, [state.catalog, state.roleId, roleId, dirty, active, onCatalog]);
      const selected = state.roleId === roleId;
      const phase = selected ? state.phase : 'closed';
      const held = ['binding','bindUnknown','ready','unknown','reading','closing','releaseUnknown','blocked'].includes(phase);
      return h('section', { className: 'bs-role-ai', 'aria-label': t('roleAI') },
        selected && phase !== 'closed' ? h('p', { role: ['unknown','bindUnknown','releaseUnknown','unavailable'].includes(phase) ? 'alert' : 'status' },
          t({ binding: 'roleAIBinding', ready: 'roleAIReady', unknown: 'roleAIUnknown', reading: 'roleAIReading',
            confirmed: 'roleAIConfirmed', closing: 'roleAIClosing', bindUnknown: 'roleAIBindUnknown', releaseUnknown: 'roleAIReleaseUnknown',
            unavailable: 'roleAIUnavailable', blocked: 'roleAIBlocked', running: 'roleAIRunning', changed: 'roleAIChanged' }[phase])) : null,
        selected && phase === 'confirmed' ? h('p', null, t(state.roleExists === false ? 'roleAIDeleted' : state.currentMatchesSavedRevision === true ? 'roleAICurrent' : state.currentMatchesSavedRevision === false ? 'roleAICurrentChanged' : 'roleAICurrentUnknown')) : null,
        selected && ['unknown','reading'].includes(phase) && state.operationId ? h('button', { type: 'button', disabled: phase === 'reading', onClick: () => { void ai.reconcile(); } }, t('publicReadOperation')) : null,
        selected && (phase === 'releaseUnknown' || state.releaseUnconfirmed) ? h('button', { type: 'button', onClick: () => { void ai.retryRelease(); } }, t('roleAIRetryRelease')) : null,
        selected && held ? h('button', { type: 'button', onClick: () => { void ai.close(); } }, t('roleAIClose')) : null);
    }

    Object.assign(zh, {
      roleIncluded: "范围内", roleExcluded: "已排除", roleExcludeConfig: "排除", roleRestoreConfig: "恢复",
      roleAssetOrigin: "形象和声音的来源配置", roleScopeSettings: "适用配置",
      realDoubaoOptional: "豆包真人配音声音ID（可选，与视频参考声音独立）",
      realNotes: "角色定位与备注",
      realPickReference: "选择本地图片",
      realReplaceReference: "更换本地图片",
      realWillClear: "保存时清除",
      realVideoBinding: "视频绑定",
      realVideoComplete: "视频绑定完整",
      realVideoIncomplete: "视频绑定待补齐",
      realUnsaved: "未保存",
      realDraft: "本地角色草稿"
    });
    Object.assign(en, {
      roleIncluded: "In scope", roleExcluded: "Excluded", roleExcludeConfig: "Exclude", roleRestoreConfig: "Restore",
      roleAssetOrigin: "Source configuration for the avatar and voice", roleScopeSettings: "Eligible configurations",
      realDoubaoOptional: "Doubao narration voice ID (optional; separate from the video reference voice)",
      realNotes: "Character role and notes",
      realPickReference: "Choose local image",
      realReplaceReference: "Replace local image",
      realWillClear: "Clear on save",
      realVideoBinding: "Video binding",
      realVideoComplete: "Video binding complete",
      realVideoIncomplete: "Video binding incomplete",
      realUnsaved: "Unsaved",
      realDraft: "Local character draft"
    });

    Object.assign(zh, { roleCardType_real: "真人角色", realIncomplete: "资料不完整也可保存为本地角色，后续可继续补充绑定。",
      realSaveRejected: "资料未保存，请修改后重试。当前草稿已保留。", realDuplicateName: "角色名称已存在，请修改名称后重试。",
      realRoleDeleted: "原角色已删除，当前编辑已保留，请返回角色库核对。",
      realImagePending: "角色已保存，本地参考图尚未确认保存。待附图片已保留，请核对或重试。", realImageRetry: "重试保存参考图", realImageCheck: "核对参考图保存结果", realImageDiscard: "移除待附图片",
      realImageDiscardConfirm: "移除本地待附图片并继续？这不会删除已经保存的参考图；此前附图结果可能仍需核对。", realImageConflictConfirm: "该角色的参考图已被修改。是否用当前待附图片替换？", realImageSaved: "角色及本地参考图已保存。", realImageLocalOnly: "参考图仅保存在本地，角色保存确认后再附图。" });
    Object.assign(en, { roleCardType_real: "Real person", realIncomplete: "Incomplete details can be saved locally. Add bindings later.",
      realSaveRejected: "The details were not saved. Edit and retry; your draft is retained.", realDuplicateName: "That character name already exists. Change the name and retry.",
      realRoleDeleted: "The original character was deleted. Your edits are retained; check the library.",
      realImagePending: "The character is saved; the local reference image is unconfirmed. The pending image is retained for checking or retry.", realImageRetry: "Retry saving reference image", realImageCheck: "Check reference image save", realImageDiscard: "Remove pending image",
      realImageDiscardConfirm: "Remove the local pending image and continue? This does not delete a saved reference image; the previous attachment may still need checking.", realImageConflictConfirm: "This character's reference image changed. Replace it with the pending image?", realImageSaved: "The character and local reference image are saved.", realImageLocalOnly: "The image stays local and is attached after the character save is confirmed." });

    function RealRoleWizard({ draft, setDraft, active, busy, unknown, dirty, readOnly = false, isNew = true,
      onSave, onReadback, onCancel, onDelete, deleteArmed = false, videoConfig, referenceImage, referenceBusy = false, referenceError,
      referenceInputHostRef, onPickReference, onClearReference, t }) {
      const [step, setStep] = React.useState(0);
      const disabled = !active || busy || unknown || readOnly || referenceBusy;
      const navigationDisabled = !active || busy || unknown || referenceBusy;
      const valid = draft.name.trim().length > 0 && draft.name.length <= 64 && draft.description.length <= 500;
      const profile = videoConfig?.providers.find(item => item.id === draft.arkProviderConfigId
        && item.credentialRef === draft.arkProviderCredentialRef);
      const configuredProfiles = (videoConfig?.providers ?? []).filter(item => item.credential?.configured === true);
      const binding = JSON.stringify([draft.arkProviderConfigId, draft.arkProviderCredentialRef]);
      const patch = change => setDraft(current => ({ ...current, ...change }));
      const button = (label, onClick, locked = disabled, primary = false) =>
        h("button", { type: "button", className: "bs-button " + (primary ? "bs-button-primary" : "bs-button-secondary"),
          disabled: locked, onClick }, label);
      const bindingState = (value, configured, clear) => draft[clear] ? t("realWillClear")
        : draft[value].trim() ? t("filled") : draft[configured] ? t("bound") : t("unbound");
      const assetField = (label, value, configured, clear) => field(t(label),
        h("div", { className: "bs-asset-field" },
          h("input", { className: "bs-input", type: "password", value: draft[value], autoComplete: "off",
            spellCheck: false, disabled,
            placeholder: draft[configured] && !draft[clear] ? t("assetSavedPlaceholder") : t("assetNewPlaceholder"),
            onChange: event => patch({ [value]: event.target.value, [clear]: false }) }),
          h("div", { className: "bs-asset-actions" },
            h("span", { className: "bs-binding-status" }, bindingState(value, configured, clear)),
            draft[configured] ? h("button", { type: "button", className: "bs-text-action", disabled,
              onClick: () => setDraft(current => ({ ...current, [value]: "", [clear]: !current[clear] })) },
              t(draft[clear] ? "undoClear" : "clearBinding")) : null)));
      const reference = h("section", { className: "bs-real-reference", "aria-label": t("roleLocalReference") },
        h("h4", null, t("roleLocalReference")),
        h("div", { className: "bs-real-reference-image" }, referenceImage?.url
          ? h("img", { src: referenceImage.url, alt: t("roleLocalReference") })
          : h("span", null, t("referenceEmpty"))),
        referenceImage?.fileName ? h("p", { className: "bs-reference-name" }, referenceImage.fileName) : null,
        h("span", { ref: referenceInputHostRef }),
        h("div", { className: "bs-reference-actions" },
          button(t(referenceImage ? "realReplaceReference" : "realPickReference"), onPickReference, disabled),
          referenceImage ? button(t("removeReference"), onClearReference, disabled) : null));
      const summary = h("aside", { className: "bs-public-summary bs-real-summary", "aria-label": t("publicBeforeSave") },
        h("h4", null, t("publicBeforeSave")),
        h("dl", null,
          h("dt", null, t("roleProvider")), h("dd", null, profile?.name || t("roleProviderUnknown")),
          h("dt", null, t("rolePortraitAsset")), h("dd", null, bindingState("arkPersonId", "personConfigured", "clearArkPersonId")),
          h("dt", null, t("roleVideoVoice")), h("dd", null, bindingState("arkVoiceId", "voiceConfigured", "clearArkVoiceId")),
          h("dt", null, t("doubaoVoiceId")), h("dd", null, bindingState("doubaoVoiceId", "doubaoVoiceConfigured", "clearDoubaoVoiceId")),
          h("dt", null, t("realVideoBinding")), h("dd", null, t(profile && projectedVideoReady(draft) ? "realVideoComplete" : "realVideoIncomplete"))));
      return h("section", { className: "bs-public-wizard bs-real-wizard", "aria-label": t("roleAddReal") },
        h("ol", { className: "bs-public-steps bs-real-steps", "aria-label": t("publicSteps") },
          ["publicAvatar", "publicVoice", "publicInfo"].map((key, index) =>
            h("li", { key, "aria-current": step === index ? "step" : undefined }, h("span", null, index + 1), t(key)))),
        h("div", { className: "bs-role-scroll" },
          step === 0 ? h("div", { className: "bs-real-columns" },
            h("section", { className: "bs-real-fields", "aria-label": t("personId") },
              field(t("videoAssetProvider"), h("select", { className: "bs-input", value: binding,
                disabled: disabled || !configuredProfiles.length,
                onChange: event => {
                  const chosen = configuredProfiles.find(item => JSON.stringify([item.id, item.credentialRef]) === event.target.value);
                  if (chosen) patch({ arkProviderConfigId: chosen.id, arkProviderCredentialRef: chosen.credentialRef });
                } },
                !configuredProfiles.some(item => JSON.stringify([item.id, item.credentialRef]) === binding)
                  ? h("option", { value: binding }, t(draft.arkProviderConfigId ? "videoOldBinding" : "publicChooseConfig")) : null,
                configuredProfiles.map(item => h("option", { key: item.id, value: JSON.stringify([item.id, item.credentialRef]) }, item.name)))),
              assetField("personId", "arkPersonId", "personConfigured", "clearArkPersonId")), reference)
          : step === 1 ? h("div", { className: "bs-real-columns" },
            h("div", { className: "bs-real-fields" },
              assetField("voiceId", "arkVoiceId", "voiceConfigured", "clearArkVoiceId"),
              assetField("realDoubaoOptional", "doubaoVoiceId", "doubaoVoiceConfigured", "clearDoubaoVoiceId")), summary)
          : h("div", { className: "bs-real-columns" }, h("div", { className: "bs-real-fields" },
              field(t("name"), h("input", { className: "bs-input", value: draft.name, maxLength: 64, required: true,
                placeholder: t("namePlaceholder"), disabled, onChange: event => patch({ name: event.target.value }) })),
              field(t("realNotes"), h("textarea", { className: "bs-textarea", value: draft.description, maxLength: 500,
                disabled, onChange: event => patch({ description: event.target.value }) }))), summary),
          referenceError ? h("p", { className: "bs-page-error", role: "alert" }, referenceError) : null,
          unknown ? h("div", { className: "bs-page-error", role: "alert" }, t("publicSaveUnknown"),
            button(t("publicReadOperation"), onReadback, !active || busy || referenceBusy)) : null),
        h("footer", { className: "bs-public-footer" },
          h("span", { className: "bs-public-selection", role: "status" }, t(dirty ? "realUnsaved" : "realDraft")),
          h("div", { className: "bs-actions-right" },
            !isNew && onDelete ? h("button", { type: "button", className: "bs-button bs-button-danger" + (deleteArmed ? " is-confirm" : ""),
              disabled, onClick: onDelete }, t(deleteArmed ? "confirmDelete" : "deleteRole")) : null,
            button(t("cancel"), onCancel, navigationDisabled),
            step > 0 ? button(t("publicPrevious"), () => setStep(step - 1), navigationDisabled) : null,
            step < 2 ? button(t(step === 0 ? "publicNextVoice" : "publicNextInfo"),
              () => setStep(step + 1), navigationDisabled, true)
              : button(t(busy ? "saving" : "saveRole"), onSave, disabled || !valid || (!isNew && !dirty), true))));
    }

    function CharacterPage(props) {
      const { t, active = true, openSection, navigation } = props;
      const session = props.roleSession ?? {};
      const restored = session.pendingRole?.editor;
      const aiState = props.useRoleAI ? props.useRoleAI(value => value) : { capable: false, phase: 'closed' };

      const [query, setQuery] = React.useState("");
      const [videoConfig, setVideoConfig] = React.useState(null), [videoConfigRevision, setVideoConfigRevision] = React.useState(0);
      const [videoConfigState, setVideoConfigState] = React.useState("loading");
      const videoProviders = videoConfig?.providers ?? null;
      React.useEffect(() => {
        if (!active) return;
        let current = true;
        const control = new AbortController(), timer = setTimeout(() => { setVideoConfigState("error"); control.abort(); }, 15000);
        setVideoConfig(null); setVideoConfigState("loading");
        videoCatalog(control.signal).then(body => { if (!control.signal.aborted) { setVideoConfig(body); setVideoConfigState("ready"); } })
          .catch(() => { if (current) setVideoConfigState("error"); })
          .finally(() => clearTimeout(timer));
        return () => { current = false; clearTimeout(timer); control.abort(); };
      }, [active, videoConfigRevision]);
      const [catalog, setCatalog] = React.useState(restored?.catalog ?? null);
      const [loading, setLoading] = React.useState(true);
      const [busy, setBusy] = React.useState(false);
      const saveLock = React.useRef(false), pendingSave = React.useRef(session.pendingRole ?? null), alive = React.useRef(true), rebindRequest = React.useRef(null);
      const catalogRequest = React.useRef(0);
      const [unknown, setUnknown] = React.useState(Boolean(session.pendingRole));
      React.useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; catalogRequest.current++; rebindRequest.current?.abort(); }; }, []);
      const [error, setError] = React.useState(null);
      const [feedback, setFeedback] = React.useState(null);
      const [selectedId, setSelectedId] = React.useState(restored?.selectedId ?? null);
      const [editing, setEditing] = React.useState(restored?.editing ?? false);
      const [creationType, setCreationType] = React.useState(restored?.creationType ?? "public");
      const [stagedImage, setStagedImage] = React.useState(session.pendingRole?.referenceImage ?? null), [stagedPreview, setStagedPreview] = React.useState(null);
      const pendingImage = React.useRef(null), [imagePending, setImagePending] = React.useState(false);
      const imageLock = React.useRef(false);
      const [roleQuery, setRoleQuery] = React.useState("");
      const [roleStatus, setRoleStatus] = React.useState("all");
      const [roleKind, setRoleKind] = React.useState("all");
      const [rolePage, setRolePage] = React.useState({ key: '', page: 0 });
      const [editorPage, setEditorPage] = React.useState({ key: '', page: 0 });
      const [pendingDiscard, setPendingDiscard] = React.useState(null);
      const [draft, setDraft] = React.useState(restored?.draft ?? blankDraft);
      const [baseline, setBaseline] = React.useState(restored?.baseline ?? blankDraft);
      const [deleteArmed, setDeleteArmed] = React.useState(false);
      const [clearImageArmed, setClearImageArmed] = React.useState(false);
      const [uploadBusy, setUploadBusy] = React.useState(false);
      const referenceInputHostRef = React.useRef(null);
      const referencePickRef = React.useRef({ owner: null, request: null });

      const selected = catalog?.config.characters.find((entry) => entry.id === selectedId);
      const dirty = JSON.stringify(draft) !== JSON.stringify(baseline) || stagedImage !== null;
      const ready = draft.builtinAssets?.source === BUILTIN_SOURCE
        ? selected?.readiness?.local?.state === "ready" : projectedReady(draft);
      const operationBusy = busy || uploadBusy || loading || unknown || imagePending;
      const aiUncertain = aiState.roleId === selectedId && ['binding', 'bindUnknown', 'ready', 'unknown', 'reading', 'closing', 'releaseUnknown'].includes(aiState.phase);
      const manualBusy = operationBusy || aiUncertain;
      useEditorLeaveGuard(props.registerLeaveGuard, () => {
        if (saveLock.current || busy || uploadBusy || unknown || imagePending || aiUncertain) {
          window.alert(t(imagePending ? 'realImagePending' : unknown ? 'publicSaveUnknown' : 'roleLeaveBusy')); return false;
        }
        return !dirty || window.confirm(t('publicDiscard'));
      }, dirty || busy || uploadBusy || unknown || imagePending || aiUncertain);
      const acceptAICatalog = React.useCallback(body => {
        if (dirty || !active || !body.config?.characters) return;
        setCatalog(body);
        const current = body.config.characters.find(row => row.id === selectedId);
        if (current) { const next = draftFrom(current); setDraft(next); setBaseline(next); }
        else { setSelectedId(null); setFeedback(t('roleAIDeleted')); }
      }, [selectedId, dirty, active, t]);


      const detachReferencePick = (request) => {
        request.input.removeEventListener("change", request.change);
        request.input.removeEventListener("cancel", request.cancel);
      };

      const retireReferencePick = (request) => {
        const state = referencePickRef.current;
        if (!request || state.request !== request) return false;
        state.request = null;
        detachReferencePick(request);
        request.input.value = "";
        request.input.remove();
        return true;
      };

      const isCurrentReferencePick = (request) => {
        const state = referencePickRef.current;
        return state.request === request && state.owner === request.owner
          && (request.kind === "stage" || !request.owner.dirty) && !request.owner.blocked
          && request.owner.roleId === request.roleId
          && request.owner.catalog.revision === request.revision
          && referenceInputHostRef.current === request.host && request.host.isConnected
          && request.input.parentNode === request.host && request.input.isConnected
          && request.input.id === "baishang-character-reference-image"
          && request.input.getAttribute("data-purpose") === "character-image"
          && request.input.getAttribute("data-role-id") === request.roleId
          && request.input.getAttribute("data-catalog-revision") === request.revision;
      };

      React.useLayoutEffect(() => {
        const state = referencePickRef.current;
        const owner = { roleId: selectedId, catalog, dirty, blocked: busy || loading || unknown || imagePending };
        state.owner = owner;
        setUploadBusy(false);
        return () => {
          if (state.owner !== owner) return;
          if (state.request?.owner === owner) retireReferencePick(state.request);
          state.owner = null;
        };
      }, [selectedId, catalog, dirty, busy, loading, unknown, imagePending, creationType]);

      const showFeedback = React.useCallback((text, isError = false) => {
        setFeedback({ text, isError });
      }, []);

      const loadCatalog = React.useCallback(async () => {
        const requestId = ++catalogRequest.current;
        setLoading(true);
        setError(null);
        try {
          const response = await fetch(ROUTE, { cache: "no-store", credentials: "same-origin" });
          const body = await response.json();
          if (!alive.current || requestId !== catalogRequest.current) return;
          if (!response.ok || !body.ok) throw new Error(body.error?.message ?? t("loadError"));
          // An unresolved save owns its immutable draft until its original receipt is verified.
          if (pendingSave.current) { setCatalog(body); return; }
          const nextId = selectedId && body.config.characters.some((entry) => entry.id === selectedId)
            ? selectedId
            : body.config.characters[0]?.id ?? null;
          const next = nextId ? draftFrom(body.config.characters.find((entry) => entry.id === nextId)) : blankDraft();
          setCatalog(body);
          setSelectedId(nextId);
          setDraft(next);
          setBaseline(next);
          setDeleteArmed(false);
          setClearImageArmed(false);
          setFeedback(null);
        } catch (reason) {
          if (alive.current && requestId === catalogRequest.current) setError(messageOf(reason));
        } finally {
          if (alive.current && requestId === catalogRequest.current) setLoading(false);
        }
      }, [selectedId, t]);

      React.useEffect(() => {
        loadCatalog();
      }, []);

      React.useEffect(() => {
        if (pendingSave.current) return;
        if (selectedId === NEW_ROLE) {
          const profile = creationType === "real" && videoConfig?.providers.find(item => item.id === videoConfig.defaultConfigId && item.credential?.configured === true);
          const next = { ...blankDraft(), ...(creationType === "real" ? { roleType: "real" } : {}),
            ...(profile ? { arkProviderConfigId: profile.id, arkProviderCredentialRef: profile.credentialRef } : {}) };
          setDraft(next);
          setBaseline(next);
          return;
        }
        if (!selected) return;
        const next = draftFrom(selected);
        setDraft(next);
        setBaseline(next);
        setDeleteArmed(false);
        setClearImageArmed(false);
      }, [selectedId, selected?.updatedAt, creationType]);

      React.useEffect(() => {
        if (selectedId !== NEW_ROLE || creationType !== "real" || draft.arkProviderConfigId || draft.arkProviderCredentialRef || unknown || busy) return;
        const profile = videoConfig?.providers.find(item => item.id === videoConfig.defaultConfigId && item.credential?.configured === true);
        if (!profile) return;
        const binding = { arkProviderConfigId: profile.id, arkProviderCredentialRef: profile.credentialRef };
        setDraft(current => current.arkProviderConfigId || current.arkProviderCredentialRef ? current : { ...current, ...binding });
        setBaseline(current => ({ ...current, ...binding }));
      }, [videoConfig, selectedId, creationType, unknown, busy]);

      const imageFile = stagedImage ?? pendingImage.current?.file ?? null;
      React.useEffect(() => {
        if (!imageFile) { setStagedPreview(null); return; }
        const url = URL.createObjectURL(imageFile);
        setStagedPreview({ url, fileName: imageFile.name, mimeType: imageFile.type, size: imageFile.size });
        return () => URL.revokeObjectURL(url);
      }, [imageFile]);

      const creationDraft = type => {
        const profile = type === "real" && videoConfig?.providers.find(item => item.id === videoConfig.defaultConfigId && item.credential?.configured === true);
        return { ...blankDraft(), ...(type === "real" ? { roleType: "real" } : {}),
          ...(profile ? { arkProviderConfigId: profile.id, arkProviderCredentialRef: profile.credentialRef } : {}) };
      };
      const choose = (id, discard = false, edit = false, type = "public") => {
        if (operationBusy) return;
        if (id === selectedId && (id !== NEW_ROLE || type === creationType)) { if (edit) setEditing(true); return; }
        if (dirty && discard !== true) { setPendingDiscard({kind: "select", id, edit, type}); return; }
        setStagedImage(null);
        if (id === NEW_ROLE) {
          const next = creationDraft(type); setCreationType(type); setDraft(next); setBaseline(next);
        } else if (id === null) {
          const next = blankDraft(); setDraft(next); setBaseline(next);
        }
        setPendingDiscard(null);
        setFeedback(null);
        setClearImageArmed(false);
        setEditing(edit);
        setSelectedId(id);
      };

      const appliedNavigation = React.useRef(null);
      React.useEffect(() => {
        if (!active || !navigation?.roleId || !catalog || operationBusy || appliedNavigation.current === navigation) return;
        appliedNavigation.current = navigation;
        if (!catalog.config.characters.some(role => role.id === navigation.roleId)) { setError(t('impactTargetUnavailable')); return; }
        choose(navigation.roleId, props.navigationAccepted === true, true);
      }, [navigation, catalog, operationBusy, active]);

      const returnToLibrary = (discard = false) => {
        if (manualBusy) return;
        if (dirty && discard !== true) { setPendingDiscard({ kind: "overview" }); return; }
        setDraft(baseline); setStagedImage(null);
        setPendingDiscard(null);
        setEditing(false);
        setDeleteArmed(false);
        setClearImageArmed(false);
      };

      const reloadCatalog = (discard = false) => {
        if (operationBusy) return;
        if (dirty && discard !== true) { setPendingDiscard({kind: "reload"}); return; }
        setPendingDiscard(null);
        setStagedImage(null);
        setVideoConfigRevision(value => value + 1);
        return loadCatalog();
      };

      const confirmDiscard = () => {
        if (operationBusy || !pendingDiscard) return;
        return pendingDiscard.kind === "reload" ? reloadCatalog(true)
          : pendingDiscard.kind === "overview" ? returnToLibrary(true) : choose(pendingDiscard.id, true, pendingDiscard.edit, pendingDiscard.type);
      };

      const mutate = async (payload, successText) => {
        if (!catalog) return null;
        setBusy(true);
        setError(null);
        try {
          const response = await fetch(ROUTE, {
            method: "POST",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ expectedRevision: catalog.revision, ...payload })
          });
          const body = await response.json();
          if (!response.ok || !body.ok) {
            const conflict = response.status === 409 && body.error?.code === "REVISION_CONFLICT";
            throw new Error(body.error?.code === "ASSET_PROVIDER_REBIND_REQUIRED"
              ? t("videoRebindRequired") : conflict ? t("conflict") : body.error?.message ?? t("loadError"));
          }
          setCatalog(body);
          showFeedback(successText);
          return body;
        } catch (reason) {
          showFeedback(messageOf(reason), true);
          return null;
        } finally {
          setBusy(false);
        }
      };

      const finishPendingImage = (body, pending) => {
        if (!alive.current || pendingImage.current !== pending) return false;
        const role = body.config?.characters.find(row => row.id === pending.id);
        if (!role) return false;
        pendingImage.current = null; setImagePending(false); setStagedImage(null);
        setCatalog(body); setSelectedId(pending.id);
        const next = draftFrom(role); setDraft(next); setBaseline(next);
        showFeedback(t("realImageSaved")); return true;
      };
      const imageReadback = async (body, pending, signal) => {
        const role = body.config?.characters.find(row => row.id === pending.id), image = role?.referenceImage;
        if (image?.sha256 !== pending.hash || image?.size !== pending.file.size || image?.mimeType !== pending.file.type) return false;
        const response = await fetch(REFERENCE_IMAGE_ROUTE + "/" + encodeURIComponent(pending.id) + "?v=" + pending.hash,
          { method: "HEAD", credentials: "same-origin", cache: "no-store", signal });
        return alive.current && pendingImage.current === pending && response.ok
          && response.headers.get("etag") === '"' + pending.hash + '"'
          && response.headers.get("content-length") === String(pending.file.size)
          && finishPendingImage(body, pending);
      };
      const attachPendingImage = async (checkFirst = false, readOnly = false) => {
        const pending = pendingImage.current;
        if (!pending || imageLock.current) return;
        imageLock.current = true; setUploadBusy(true);
        const control = new AbortController(), timer = setTimeout(() => control.abort(), 15000);
        try {
          if (!pending.hash) pending.hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await pending.file.arrayBuffer())))
            .map(value => value.toString(16).padStart(2, "0")).join("");
          if (!alive.current || pendingImage.current !== pending) return;
          if (checkFirst) {
            const response = await fetch(ROUTE, { credentials: "same-origin", cache: "no-store", signal: control.signal });
            const body = await response.json();
            if (!alive.current || pendingImage.current !== pending) return;
            if (!response.ok || body.ok !== true || typeof body.revision !== "string" || !Array.isArray(body.config?.characters)) throw new Error("IMAGE_UNCONFIRMED");
            const role = body.config.characters.find(row => row.id === pending.id);
            if (!role) { showFeedback(t("realRoleDeleted"), true); return; }
            if (await imageReadback(body, pending, control.signal)) return;
            if (!alive.current || pendingImage.current !== pending) return;
            if (readOnly) { showFeedback(t("realImagePending"), true); return; }
            if (role.referenceImage?.sha256 !== pending.hash && publicKey(role.referenceImage ?? null) !== publicKey(pending.originalImage)
              && !window.confirm(t("realImageConflictConfirm") + "\n" + role.name)) return;
            pending.revision = body.revision;
          }
          const response = await fetch(REFERENCE_IMAGE_ROUTE + "/" + encodeURIComponent(pending.id), {
            method: "POST", credentials: "same-origin", signal: control.signal,
            headers: { "content-type": pending.file.type, "if-match": pending.revision, "x-file-name": encodeURIComponent(pending.file.name) }, body: pending.file
          });
          const body = await response.json();
          if (!alive.current || pendingImage.current !== pending) return;
          if (!response.ok || body.ok !== true || typeof body.revision !== "string" || !Array.isArray(body.config?.characters)
            || !await imageReadback(body, pending, control.signal)) throw new Error("IMAGE_UNCONFIRMED");
        } catch { if (alive.current && pendingImage.current === pending) showFeedback(t("realImagePending"), true); }
        finally { clearTimeout(timer); imageLock.current = false; if (alive.current) setUploadBusy(false); }
      };

      const acceptSavedOperation = async (body, pending) => {
        const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(publicKey(pending.digestBody)))))
          .map(value => value.toString(16).padStart(2, "0")).join("");
        const op = body.operation;
        if (!alive.current || pendingSave.current !== pending || body.ok !== true || op?.state !== "CONFIRMED"
          || op.operationId !== pending.body.operationId || op.action !== pending.body.action || op.requestDigest !== digest
          || typeof op.changedId !== "string" || !op.changedId || (op.action === "updateCharacter" && op.changedId !== pending.body.id)
          || typeof body.revision !== "string" || !Array.isArray(body.config?.characters)) return false;
        pendingSave.current = null; if (session.pendingRole === pending) session.pendingRole = null;
        setUnknown(false); setCatalog(body);
        const saved = body.config.characters.find(entry => entry.id === op.changedId);
        if (pending.referenceImage) {
          pendingImage.current = { id: op.changedId, revision: body.revision, file: pending.referenceImage, hash: null, originalImage: pending.originalImage };
          setStagedImage(null); setImagePending(true);
        }
        if (!saved) {
          setSelectedId(null); setDraft(blankDraft()); setBaseline(blankDraft());
          showFeedback(t("publicSavedChanged"), true); return true;
        }
        setSelectedId(op.changedId);
        const next = draftFrom(saved); setDraft(next); setBaseline(next); setClearImageArmed(false);
        showFeedback(t("roleSaved"));
        if (pending.referenceImage) {
          if (publicKey(saved.referenceImage ?? null) === publicKey(pending.originalImage)) await attachPendingImage();
          else showFeedback(t("realImagePending"), true);
        }
        return true;
      };
      const readSavedOperation = async () => {
        const pending = pendingSave.current;
        if (!pending || saveLock.current) return;
        saveLock.current = true; setBusy(true);
        const control = new AbortController(), timer = setTimeout(() => control.abort(), 15000);
        try {
          const response = await fetch(ROUTE + "?" + new URLSearchParams({ operationId: pending.body.operationId }),
            { credentials: "same-origin", cache: "no-store", signal: control.signal });
          const body = await response.json();
          if (!response.ok || !await acceptSavedOperation(body, pending)) {
            if (alive.current) { setUnknown(true); showFeedback(t("publicSaveUnknown"), true); }
          }
        } catch { if (alive.current) { setUnknown(true); showFeedback(t("publicSaveUnknown"), true); } }
        finally { clearTimeout(timer); saveLock.current = false; if (alive.current) setBusy(false); }
      };
      const rebindPublicRole = async profile => {
        if (operationBusy || rebindRequest.current || !draft.providerSelection) return;
        const control = new AbortController(); rebindRequest.current = control; setBusy(true);
        const timer = setTimeout(() => control.abort(), 15000);
        try {
          const summary = await publicRead("public-config", undefined, control.signal);
          if (!alive.current || control.signal.aborted) return;
          const current = summary.providers?.find(item => item.configId === profile.id && item.credentialRef === profile.credentialRef);
          if (!current?.configured || typeof current.revision !== "string" || !current.revision || !current.scope
            || !["region", "project", "identityRef", "managementCredentialVersionRef"].every(key => Object.hasOwn(current.scope, key))) throw new Error("CONFIG_UNAVAILABLE");
          const next = { ...publicBinding(current), scope: current.scope };
          if (publicKey(next) === publicKey(draft.providerSelection)) return;
          if (!window.confirm(t("publicRebindConfirm"))) return;
          setDraft(old => ({ ...old, providerSelection: next,
            arkProviderConfigId: current.configId, arkProviderCredentialRef: current.credentialRef,
            arkPersonId: "", arkVoiceId: "", clearArkPersonId: true, clearArkVoiceId: true }));
          setFeedback(null);
        } catch { if (alive.current) showFeedback(t("publicConfigError"), true); }
        finally { clearTimeout(timer); rebindRequest.current = null; if (alive.current) setBusy(false); }
      };
      const saveRole = async ({ arkConfigExclusion } = {}) => {
        if (saveLock.current || pendingSave.current || pendingImage.current || !catalog) return;
        const tagValues = draft.personalityTags ?? [];
        if ((draft.personalityTagInput ?? "").trim() || tagValues.length > 8 || new Set(tagValues).size !== tagValues.length || tagValues.some(value => !value || Array.from(value).length > 24)
          || roleTextLength(draft.usageNotes ?? "") > 200 || !draft.name.trim()) { showFeedback(t("publicTagsInvalid"), true); return; }
        saveLock.current = true; setBusy(true); setError(null);
        const action = selectedId === NEW_ROLE ? "createCharacter" : "updateCharacter";
        const control = new AbortController(), timer = setTimeout(() => control.abort(), 15000);
        let pending = null;
        try {
          const revision = catalog.revision;
          const digestBody = JSON.parse(JSON.stringify({ expectedRevision: revision, action,
            ...(action === "updateCharacter" ? { id: selectedId } : {}), character: arkConfigExclusion ? { arkConfigExclusion } : rolePayload(draft) }));
          pending = { digestBody, body: { ...digestBody, operationId: crypto.randomUUID() }, referenceImage: stagedImage, originalImage: selected?.referenceImage ?? null,
            editor: { catalog, selectedId, editing, creationType, draft, baseline } };
          pendingSave.current = pending; session.pendingRole = pending;
          const response = await fetch(ROUTE, { method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" }, body: JSON.stringify(pending.body), signal: control.signal });
          const body = await response.json();
          if (!alive.current) return;
          if (!response.ok || !body.ok) {
            const code = body.ok === false && body.error?.code;
            const bindingRejected = arkConfigExclusion && (response.status === 409
              && ["CONFIG_OWNERSHIP_UNCONFIRMED", "PROVIDER_BINDING_CHANGED", "CREDENTIAL_NOT_CONFIGURED", "VIDEO_BINDING_INCOMPLETE"].includes(code)
              || response.status === 503 && code === "PROVIDER_SERVICE_UNAVAILABLE");
            const rejected = bindingRejected || response.status === 422 && ["REQUIRED", "INVALID_ASSET_ID", "INVALID_ROLE_TYPE", "LIMIT_REACHED"].includes(code)
              || response.status === 409 && ["DUPLICATE_NAME", "ASSET_PROVIDER_REBIND_REQUIRED", "REAL_ROLE_SOURCE_CONFLICT"].includes(code);
            if (rejected && pendingSave.current === pending) {
              pendingSave.current = null; if (session.pendingRole === pending) session.pendingRole = null; setUnknown(false);
              showFeedback(bindingRejected ? body.error.message : t(code === "DUPLICATE_NAME" ? "realDuplicateName" : code === "ASSET_PROVIDER_REBIND_REQUIRED" ? "videoRebindRequired" : "realSaveRejected"), true);
              return;
            }
            throw new Error("WRITE_UNKNOWN");
          }
          if (!await acceptSavedOperation(body, pending)) throw new Error("WRITE_UNKNOWN");
        } catch {
          if (alive.current) {
            if (pending && pendingSave.current === pending) { setUnknown(true); showFeedback(t("publicSaveUnknown"), true); }
            else showFeedback(t("realSaveRejected"), true);
          }
        } finally { clearTimeout(timer); saveLock.current = false; if (alive.current) setBusy(false); }
      };

      const deleteRole = async () => {
        if (!selected || selectedId === NEW_ROLE) return;
        if (!deleteArmed) {
          setDeleteArmed(true);
          return;
        }
        const body = await mutate({ action: "deleteCharacter", id: selected.id }, t("roleDeleted"));
        if (!body) return;
        const nextId = body.config.characters[0]?.id ?? null;
        setSelectedId(nextId);
        setDeleteArmed(false);
        if (!nextId) {
          const next = blankDraft();
          setDraft(next);
          setBaseline(next);
        }
      };

      const uploadReferenceImage = async (event, request) => {
        if (referencePickRef.current.request !== request || request.phase !== "pending") return;
        const input = event.currentTarget;
        if (!isCurrentReferencePick(request) || input !== request.input
          || event.target !== input || input.disabled) {
          retireReferencePick(request);
          showFeedback(t("referencePickExpired"), true);
          return;
        }
        const files = input.files;
        const file = files?.length === 1 ? files[0] : null;
        if (!file) {
          retireReferencePick(request);
          if (files?.length) showFeedback(t("referenceInvalid"), true);
          return;
        }
        request.phase = "uploading";
        detachReferencePick(request);
        input.disabled = true;
        if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
          showFeedback(t("referenceInvalid"), true);
          retireReferencePick(request);
          return;
        }
        if (file.size < 1 || file.size > MAX_REFERENCE_IMAGE_BYTES) {
          showFeedback(t("referenceTooLarge"), true);
          retireReferencePick(request);
          return;
        }
        if (request.kind === "stage") {
          setStagedImage(file); retireReferencePick(request); setFeedback(null); return;
        }
        setUploadBusy(true);
        try {
          const response = await fetch(`${REFERENCE_IMAGE_ROUTE}/${encodeURIComponent(request.roleId)}`, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "content-type": file.type,
              "if-match": request.revision,
              "x-file-name": encodeURIComponent(file.name)
            },
            body: file
          });
          const body = await response.json();
          if (!isCurrentReferencePick(request)) return;
          if (!response.ok || !body.ok) {
            const conflict = response.status === 409 && body.error?.code === "REVISION_CONFLICT";
            throw new Error(conflict ? t("conflict") : body.error?.message ?? t("loadError"));
          }
          setCatalog(body);
          showFeedback(t("referenceUploaded"));
        } catch (reason) {
          if (isCurrentReferencePick(request)) showFeedback(messageOf(reason), true);
        } finally {
          if (retireReferencePick(request)) setUploadBusy(false);
        }
      };

      const beginReferencePick = () => {
        const state = referencePickRef.current;
        const host = referenceInputHostRef.current;
        if (state.request) return;
        const stage = selectedId === NEW_ROLE && draft.roleType === "real";
        if (!host || !host.isConnected || operationBusy || (!stage && (dirty || !selected || selected.id !== selectedId)) || !catalog
          || !state.owner || state.owner.roleId !== selectedId || state.owner.catalog !== catalog
          || typeof catalog.revision !== "string" || !catalog.revision) return;
        // A fresh node keeps late events from an old chooser away from the next pick.
        const input = document.createElement("input");
        input.type = "file";
        input.id = "baishang-character-reference-image";
        input.className = "bs-file-input";
        input.hidden = true;
        input.accept = "image/png,image/jpeg,image/webp";
        input.multiple = false;
        input.setAttribute("data-purpose", "character-image");
        input.setAttribute("data-role-id", selectedId);
        input.setAttribute("data-catalog-revision", catalog.revision);
        const request = { input, host, owner: state.owner, kind: stage ? "stage" : "upload", roleId: selectedId, revision: catalog.revision, phase: "pending" };
        request.change = (event) => uploadReferenceImage(event, request);
        request.cancel = () => {
          if (request.phase === "pending") retireReferencePick(request);
        };
        state.request = request;
        try {
          host.appendChild(input);
          if (!isCurrentReferencePick(request)) {
            retireReferencePick(request);
            showFeedback(t("referencePickExpired"), true);
            return;
          }
          setClearImageArmed(false);
          input.addEventListener("change", request.change);
          input.addEventListener("cancel", request.cancel);
          input.click();
        } catch (reason) {
          if (retireReferencePick(request)) showFeedback(messageOf(reason), true);
        }
      };

      const clearReferenceImage = async () => {
        if (!selected?.referenceImage || selectedId === NEW_ROLE) return;
        if (dirty) {
          showFeedback(t("saveChangesBeforeUpload"), true);
          return;
        }
        if (!clearImageArmed) {
          setClearImageArmed(true);
          return;
        }
        const body = await mutate({ action: "clearReferenceImage", id: selected.id }, t("referenceRemoved"));
        if (body) setClearImageArmed(false);
      };

      const updateDraft = (key, value) => {
        setPendingDiscard(null);
        setDeleteArmed(false);
        setClearImageArmed(false);
        setDraft((current) => ({ ...current, [key]: value }));
      };

      const updateAssetDraft = (field, clearField, value) => {
        setPendingDiscard(null);
        setDeleteArmed(false);
        setClearImageArmed(false);
        setDraft((current) => ({ ...current, [field]: value, [clearField]: false }));
      };

      const clearAsset = (kind) => {
        setPendingDiscard(null);
        setDeleteArmed(false);
        setClearImageArmed(false);
        setDraft((current) => {
          const change = kind === "person"
            ? { clearArkPersonId: !current.clearArkPersonId, arkPersonId: "" }
            : kind === "arkVoice"
              ? { clearArkVoiceId: !current.clearArkVoiceId, arkVoiceId: "" }
              : { clearDoubaoVoiceId: !current.clearDoubaoVoiceId, doubaoVoiceId: "" };
          return { ...current, ...change };
        });
      };

      const visibleRoles = (catalog?.config.characters ?? []).filter(character =>
        normalizeRoleText(character.name + ' ' + character.description).toLocaleLowerCase().includes(normalizeRoleText(query).toLocaleLowerCase()));
      const editorPageKey = publicKey([query, catalog?.revision]);
      const editorOffset = editorPage.key === editorPageKey ? Math.min(editorPage.page, Math.max(0, Math.ceil(visibleRoles.length / 24) - 1)) : 0;
      const list = h("aside", { className: "bs-role-list" },
        h("div", { className: "bs-role-list-head" },
          h("button", {
            className: "bs-button bs-button-secondary bs-role-add",
            type: "button",
            disabled: operationBusy,
            onClick: () => choose(NEW_ROLE)
          }, h("span", { "aria-hidden": true }, "+"), t("createRole")),
          h('input', { className: 'bs-input bs-role-search', type: 'search', 'aria-label': t('roleSearch'), placeholder: t('roleSearch'), value: query, maxLength: 200,
            onChange: event => setQuery(event.target.value) })
        ),
        query && !visibleRoles.length ? h('p', { role: 'status', className: 'bs-section-copy' }, t('roleNoMatch')) : null,
        h("ul", { className: "bs-role-items" },
          visibleRoles.slice(editorOffset * 24, (editorOffset + 1) * 24).map((character) => h("li", { key: character.id },
            h("button", {
              type: "button",
              className: `bs-role-item${selectedId === character.id ? " is-active" : ""}`,
              disabled: operationBusy,
              onClick: () => choose(character.id, false, true),
              "aria-label": character.name, "aria-pressed": selectedId === character.id
            },
              h("span", { className: "bs-role-avatar", "aria-hidden": true }, h(RolePortrait, { character, active, t })),
              h("span", { className: "bs-role-name" }, character.name),
              h("span", { className: "bs-role-meta" },
                h("span", { className: `bs-mini-dot${character.ready ? " is-ready" : ""}` }),
                character.ready ? t("ready") : t("incomplete")
              )
            )
          ))
        ),
        visibleRoles.length > 24 ? h("div", { className: "bs-resource-actions" },
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: editorOffset === 0,
            onClick: () => setEditorPage({ key: editorPageKey, page: editorOffset - 1 }) }, t("publicPrevious")),
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: (editorOffset + 1) * 24 >= visibleRoles.length,
            onClick: () => setEditorPage({ key: editorPageKey, page: editorOffset + 1 }) }, t("resourceNextPage"))) : null
      );

      let editor;
      if (selectedId === null) {
        editor = h("div", { className: "bs-empty" },
          h("div", { className: "bs-empty-mark", "aria-hidden": true }, "角"),
          h("strong", null, t("emptyTitle")),
          h("button", { className: "bs-button bs-button-primary", type: "button", disabled: operationBusy, onClick: () => choose(NEW_ROLE) }, t("createRole"))
        );
      } else {
        const newRole = selectedId === NEW_ROLE;
        const manual = manualArkRole(selected);
        const personBound = !draft.clearArkPersonId && (draft.personConfigured || draft.arkPersonId.trim().length > 0);
        const voiceBound = !draft.clearArkVoiceId && (draft.voiceConfigured || draft.arkVoiceId.trim().length > 0);
        const doubaoVoiceBound = !draft.clearDoubaoVoiceId && (draft.doubaoVoiceConfigured || draft.doubaoVoiceId.trim().length > 0);
        editor = h("div", { className: "bs-role-editor" },
          h("div", { className: "bs-role-scroll" },
          h("div", { className: "bs-editor-top" },
            h("div", null,
              h("h4", { className: "bs-editor-title" }, newRole ? t("newRole") : selected?.name ?? draft.name),
              h("span", { className: `bs-badge${ready ? " is-ready" : ""}` }, ready ? t("ready") : t("draft"))
            )
          ),
          !manual ? h(RoleVideoModel, { catalog: videoConfig, binding: draft.builtinAssets ? null : draft, disabled: manualBusy, openSection, t }) : null,
          !draft.builtinAssets && videoProviders?.some(profile => profile.id === draft.arkProviderConfigId && profile.credentialRef !== draft.arkProviderCredentialRef)
            ? h("p", { className: "bs-page-error", role: "status" }, t("keyChanged")) : null,
          dirty && !draft.builtinAssets ? h(RoleReadiness, { draft, revision: catalog.revision, roleId: selected?.id, active, busy: operationBusy, unknown, t }) : null,
          props.roleAI ? h(RoleAIPanel, { ai: props.roleAI, state: aiState, roleId: selected?.id, revision: catalog.revision,
            active, dirty, busy: operationBusy, onCatalog: acceptAICatalog, renderSlot: props.renderSlot, SessionProvider: props.SessionProvider, t })
            : null,
          !draft.builtinAssets && videoProviders?.find(profile => profile.id === draft.arkProviderConfigId) ? h(ProviderImpact, {
            key: draft.arkProviderConfigId, profile: videoProviders.find(profile => profile.id === draft.arkProviderConfigId),
            revision: catalog.revision, busy: operationBusy || !active, openSection, t }) : null,
          selected?.builtinAssets ? h(BuiltinRoleSummary, { key: selected.id, assets: selected.builtinAssets, active: active && !operationBusy, t }) : null,
          selected?.publicAssets?.avatar ? h("div", { className: "bs-public-summary" },
            h(PublicImage, { reference: selected.publicAssets.avatar.previewRef, selection: selected.providerSelection, active, t }),
            h("p", null, selected.publicAssets.avatar.name), h("p", null, selected.publicAssets.voice?.name)) : null,
          h("div", { className: "bs-form-row" },
            field(t("name"), h("input", {
              className: "bs-input",
              value: draft.name,
              maxLength: 64,
              placeholder: t("namePlaceholder"),
              disabled: manualBusy,
              onChange: (event) => updateDraft("name", event.target.value)
            }), "bs-field-full"),
            field(t("description"), h("textarea", {
              className: "bs-textarea",
              value: draft.description,
              maxLength: 500,
              placeholder: t("descriptionPlaceholder"),
              disabled: manualBusy,
              onChange: (event) => updateDraft("description", event.target.value)
            }), "bs-field-full"),
            h("div", { className: "bs-field bs-field-full" },
              h("span", { className: "bs-label" }, t("referenceImage")),
              h("div", { className: "bs-reference" },
              h("div", { className: "bs-reference-preview" },
                selected?.referenceImage
                  ? h("img", { src: selected.referenceImage.url, alt: `${draft.name || selected.name}参考图` })
                  : h("span", null, t("referenceEmpty"))
              ),
              h("div", { className: "bs-reference-copy" },
                h("span", { className: "bs-reference-name" }, selected?.referenceImage?.fileName ?? t("referenceEmpty")),
                h("p", { className: "bs-reference-meta" },
                  selected?.referenceImage
                    ? `${selected.referenceImage.mimeType.replace("image/", "").toUpperCase()} · ${formatBytes(selected.referenceImage.size)}`
                    : newRole
                      ? t("saveBeforeUpload")
                      : dirty
                        ? t("saveChangesBeforeUpload")
                        : t("referenceEmptyHint")
                ),
                h("span", { ref: referenceInputHostRef }),
                h("div", { className: "bs-reference-actions" },
                  h("button", {
                    className: "bs-button bs-button-secondary",
                    type: "button",
                    disabled: newRole || dirty || manualBusy,
                    onClick: beginReferencePick
                  }, uploadBusy ? t("uploadingReference") : selected?.referenceImage ? t("replaceReference") : t("uploadReference")),
                  selected?.referenceImage ? h("button", {
                    className: `bs-button bs-button-danger${clearImageArmed ? " is-confirm" : ""}`,
                    type: "button",
                    disabled: manualBusy || dirty,
                    onClick: clearReferenceImage
                  }, clearImageArmed ? t("confirmRemoveReference") : t("removeReference")) : null
                )
              )
            )),
            !draft.builtinAssets ? h('details', { className: 'bs-field-full' }, h('summary', null, t('roleAdvanced')),
              h('div', { className: 'bs-form-row' },
            manual ? h("fieldset", { className: "bs-field bs-field-full" },
              h("legend", null, t("roleScopeSettings")),
              !videoProviders ? h("p", { role: "status" }, t("videoLoadFailed")) : videoProviders.map(profile => {
                const excluded = selected.arkExcludedConfigIds?.includes(profile.id) === true;
                const action = t(excluded ? "roleRestoreConfig" : "roleExcludeConfig");
                return h("div", { className: "bs-asset-actions", key: profile.id },
                  h("span", null, profile.name + " · " + t(excluded ? "roleExcluded" : "roleIncluded")),
                  h("button", { type: "button", className: "bs-button bs-button-secondary",
                    "aria-label": action + " " + profile.name,
                    disabled: dirty || manualBusy || profile.ownership !== "owned",
                    onClick: () => saveRole({ arkConfigExclusion: { configId: profile.id, revision: profile.revision,
                      credentialRef: profile.credentialRef, excluded: !excluded } }) }, action));
              })) : null,
            field(t(manual ? "roleAssetOrigin" : "videoAssetProvider"), h("div", null,
              h("select", { className: "bs-input", value: JSON.stringify([draft.arkProviderConfigId, draft.arkProviderCredentialRef]), disabled: manualBusy || !videoProviders,
                "aria-label": t(manual ? "roleAssetOrigin" : "videoAssetProvider"),
                onChange: event => {
                  const profile = videoProviders.find(entry => JSON.stringify([entry.id, entry.credentialRef]) === event.target.value);
                  if (!profile) return;
                  if (draft.providerSelection) void rebindPublicRole(profile);
                  else setDraft(current => ({ ...current, arkProviderConfigId: profile.id, arkProviderCredentialRef: profile.credentialRef }));
                } },
                !videoProviders?.some(profile => profile.id === draft.arkProviderConfigId && profile.credentialRef === draft.arkProviderCredentialRef)
                  ? h("option", { value: JSON.stringify([draft.arkProviderConfigId, draft.arkProviderCredentialRef]) }, t(videoProviders?.some(profile => profile.id === draft.arkProviderConfigId) ? "videoOldBinding" : "videoMissingProvider")) : null,
                ...(videoProviders ?? []).map(profile => h("option", { value: JSON.stringify([profile.id, profile.credentialRef]), key: profile.id }, profile.name))),
              draft.providerSelection ? h("button", { className: "bs-button bs-button-secondary", type: "button", disabled: manualBusy || !videoProviders?.some(profile => profile.id === draft.arkProviderConfigId && profile.credentialRef === draft.arkProviderCredentialRef),
                onClick: () => { const profile = videoProviders.find(item => item.id === draft.arkProviderConfigId && item.credentialRef === draft.arkProviderCredentialRef); if (profile) void rebindPublicRole(profile); } }, t("publicRebindExisting")) : null,
              !videoProviders ? h("p", { role: "status" }, t("videoLoadFailed")) : null
            )),
            field(bindingLabel(t("personId"), personBound, t), h("div", { className: "bs-asset-field" },
              h("input", {
                className: "bs-input",
                type: "password",
                value: draft.arkPersonId,
                autoComplete: "off",
                spellCheck: false,
                disabled: manualBusy,
                placeholder: draft.personConfigured && !draft.clearArkPersonId ? t("assetSavedPlaceholder") : t("assetNewPlaceholder"),
                onChange: (event) => updateAssetDraft("arkPersonId", "clearArkPersonId", event.target.value)
              }),
              draft.personConfigured ? h("div", { className: "bs-asset-actions" },
                h("button", { className: "bs-text-action", type: "button", disabled: manualBusy, onClick: () => clearAsset("person") }, draft.clearArkPersonId ? t("undoClear") : t("clearBinding"))
              ) : null
            )),
            field(bindingLabel(t("voiceId"), voiceBound, t), h("div", { className: "bs-asset-field" },
              h("input", {
                className: "bs-input",
                type: "password",
                value: draft.arkVoiceId,
                autoComplete: "off",
                spellCheck: false,
                disabled: manualBusy,
                placeholder: draft.voiceConfigured && !draft.clearArkVoiceId ? t("assetSavedPlaceholder") : t("assetNewPlaceholder"),
                onChange: (event) => updateAssetDraft("arkVoiceId", "clearArkVoiceId", event.target.value)
              }),
              draft.voiceConfigured ? h("div", { className: "bs-asset-actions" },
                h("button", { className: "bs-text-action", type: "button", disabled: manualBusy, onClick: () => clearAsset("arkVoice") }, draft.clearArkVoiceId ? t("undoClear") : t("clearBinding"))
              ) : null
            )),
            field(bindingLabel(t("doubaoVoiceId"), doubaoVoiceBound, t), h("div", { className: "bs-asset-field" },
              h("input", {
                className: "bs-input",
                type: "password",
                value: draft.doubaoVoiceId,
                autoComplete: "off",
                spellCheck: false,
                disabled: manualBusy,
                placeholder: draft.doubaoVoiceConfigured && !draft.clearDoubaoVoiceId ? t("assetSavedPlaceholder") : t("assetNewPlaceholder"),
                onChange: (event) => updateAssetDraft("doubaoVoiceId", "clearDoubaoVoiceId", event.target.value)
              }),
              draft.doubaoVoiceConfigured ? h("div", { className: "bs-asset-actions" },
                h("button", { className: "bs-text-action", type: "button", disabled: manualBusy, onClick: () => clearAsset("doubaoVoice") }, draft.clearDoubaoVoiceId ? t("undoClear") : t("clearBinding"))
              ) : null
            ), "bs-field-full"))) : null
          ),
          h("div", { className: "bs-form-row" },
            h(RoleTags, { draft, setDraft, disabled: manualBusy, t }),
            field(t("publicNotes"), h("textarea", { className: "bs-textarea", value: draft.usageNotes ?? "", disabled: manualBusy,
              onChange: event => updateDraft("usageNotes", event.target.value) })))),
          h("div", { className: "bs-editor-actions" },
            !newRole ? h("button", {
              className: `bs-button bs-button-danger${deleteArmed ? " is-confirm" : ""}`,
              type: "button",
              disabled: manualBusy,
              onClick: deleteRole
            }, deleteArmed ? t("confirmDelete") : t("deleteRole")) : null,
            h("div", { className: "bs-actions-right" },
              h("button", {
                className: "bs-button bs-button-secondary",
                type: "button",
                disabled: manualBusy || !dirty,
                onClick: () => {
                  setDraft(baseline);
                  setDeleteArmed(false);
                  setClearImageArmed(false);
                }
              }, t("cancel")),
              h("button", {
                className: "bs-button bs-button-primary",
                type: "button",
                disabled: manualBusy || !dirty || !draft.name.trim() || !!(draft.personalityTagInput ?? "").trim(),
                onClick: saveRole
              }, busy ? t("saving") : t("saveRole"))
            )
          )
        );
      }

      if (selectedId === NEW_ROLE && creationType === "real") editor = h(RealRoleWizard, { draft, setDraft, active, busy, unknown, dirty, videoConfig, t,
        referenceImage: stagedPreview, referenceInputHostRef, referenceBusy: uploadBusy,
        onPickReference: beginReferencePick, onClearReference: () => setStagedImage(null),
        onSave: saveRole, onReadback: readSavedOperation, onCancel: () => {
          if (!dirty || window.confirm(t("publicDiscard"))) choose(catalog.config.characters[0]?.id ?? null, true);
        } });
      else if (selectedId === NEW_ROLE) editor = h(PublicRoleWizard, { draft, setDraft, revision: catalog.revision, active, busy, unknown, dirty,
        onSave: saveRole, onReadback: readSavedOperation, onCancel: () => {
          if (!dirty || window.confirm(t("publicDiscard"))) choose(catalog.config.characters[0]?.id ?? null, true);
        }, openSection, videoConfig, t });
      const characters = catalog?.config.characters ?? [];
      const overviewQuery = normalizeRoleText(roleQuery).toLocaleLowerCase();
      const visibleCharacters = characters.filter(character =>
        (roleKind === "all" || roleCategory(character) === roleKind)
        && (roleStatus === "all" || roleLocalStatus(character) === roleStatus)
        && [character.name, character.description, character.usageNotes].some(value => normalizeRoleText(value ?? "").toLocaleLowerCase().includes(overviewQuery)));
      const visibleSelected = visibleCharacters.find(character => character.id === selectedId);
      const rolePageKey = publicKey([overviewQuery, roleKind, roleStatus, catalog?.revision]);
      const roleOffset = rolePage.key === rolePageKey ? Math.min(rolePage.page, Math.max(0, Math.ceil(visibleCharacters.length / 24) - 1)) : 0;
      const clearFilters = () => { setRoleQuery(""); setRoleStatus("all"); setRoleKind("all"); };
      const editButton = character => h("button", { className: "bs-button bs-button-primary", type: "button", disabled: operationBusy,
        "aria-label": t("roleEdit") + " " + character.name, onClick: () => choose(character.id, false, true) }, t("roleEdit"));
      const overview = h("div", { className: "bs-role-overview" },
        h("div", { className: "bs-library-toolbar" },
          h("input", { className: "bs-input", type: "search", "aria-label": t("roleSearch"), placeholder: t("roleSearch"), value: roleQuery, onChange: event => setRoleQuery(event.target.value) }),
          h("button", { className: "bs-button bs-button-primary", type: "button", disabled: operationBusy, onClick: () => choose(NEW_ROLE) }, t("createRole")),
          h("details", { className: "bs-library-tools" }, h("summary", null, t("roleTools")),
            h("div", { className: "bs-library-tools-content" },
              h("select", { className: "bs-input", "aria-label": t("roleAllStatus"), value: roleStatus, onChange: event => setRoleStatus(event.target.value) },
                h("option", { value: "all" }, t("roleAllStatus")), ...["ready", "incomplete", "unknown"].map(status => h("option", { key: status, value: status }, t("roleStatus_" + status)))),
              h("button", { className: "bs-button bs-button-secondary", type: "button", disabled: operationBusy, onClick: () => choose(NEW_ROLE, false, false, "real") }, t("roleAddReal")),
              h("button", { className: "bs-button bs-button-secondary", type: "button", disabled: operationBusy, onClick: () => reloadCatalog() }, t("reload"))))),
        null,
        h("div", { className: "bs-library-categories", role: "group", "aria-label": t("characterLibrary") },
          ...["all", "public", "real"].map(kind => h("button", { key: kind, type: "button", "aria-pressed": roleKind === kind, onClick: () => setRoleKind(kind) }, t("roleCategory_" + kind))),
          h("span", { className: "bs-library-count", role: "status" }, visibleCharacters.length + " / " + characters.length)),
        h("div", { className: "bs-library-layout" },
          h("ul", { className: "bs-library-grid", "aria-label": t("rolesTitle") },
            ...visibleCharacters.slice(roleOffset * 24, (roleOffset + 1) * 24).map(character => h("li", { key: character.id },
              h("article", { className: "bs-library-card" + (character.id === selectedId ? " is-selected" : ""), "data-role-card": character.id },
                h("button", { className: "bs-library-select", type: "button", disabled: operationBusy, "aria-label": t("roleSelect") + " " + character.name,
                  "aria-pressed": character.id === selectedId, onClick: () => choose(character.id) },
                  h("div", { className: "bs-library-portrait" }, h(RolePortrait, { character, active, t })), h("strong", null, character.name),
                  h("span", { className: "bs-badge" }, t("roleCardType_" + roleCategory(character))))))),
            !visibleCharacters.length ? h("li", { className: "bs-library-empty" },
              h("strong", null, t(characters.length ? "roleNoResults" : "emptyTitle")),
              (roleQuery || roleStatus !== "all" || roleKind !== "all") ? h("button", { className: "bs-button bs-button-secondary", type: "button", onClick: clearFilters }, t("publicClearFilters")) : null) : null),
          visibleSelected ? h(RoleDetailInspector, { key: visibleSelected.id, character: visibleSelected, videoConfig, videoConfigState,
            active, disabled: operationBusy, openSection, editButton, t })
            : h("aside", { className: "bs-library-inspector bs-library-empty", "aria-label": t("roleDetails") }, t("rolePickVisible"))),
        visibleCharacters.length > 24 ? h("div", { className: "bs-resource-actions bs-library-pagination" },
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: roleOffset === 0,
            onClick: () => setRolePage({ key: rolePageKey, page: roleOffset - 1 }) }, t("publicPrevious")),
          h("span", { role: "status" }, (roleOffset + 1) + " / " + Math.ceil(visibleCharacters.length / 24)),
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: (roleOffset + 1) * 24 >= visibleCharacters.length,
            onClick: () => setRolePage({ key: rolePageKey, page: roleOffset + 1 }) }, t("resourceNextPage"))) : null);
      const roleSection = h("section", { className: "bs-section bs-library-section" },
        selectedId === NEW_ROLE ? editor : editing ? h("div", { className: "bs-role-edit-page" },
          h("button", { className: "bs-button bs-button-secondary bs-library-editor-nav", type: "button", disabled: manualBusy, onClick: () => returnToLibrary() }, t("roleReturn")),
          selected ? h("div", { className: "bs-role-shell" }, list, editor) : h("p", { role: "status" }, t("roleSelectionExpired"))) : overview);

      return h("div", { className: "bs-character-page bs-character-content" + (selectedId === NEW_ROLE ? " is-creating" : "") },
        pendingDiscard ? h("div", { className: "bs-page-error", role: "alert" },
          h("p", null, t(pendingDiscard.kind === "reload" ? "reloadUnsaved" : "unsaved")),
          h("button", { className: "bs-button bs-button-secondary", type: "button", disabled: operationBusy, onClick: () => setPendingDiscard(null) }, t("cancel")),
          h("button", { className: "bs-button bs-button-danger", type: "button", disabled: operationBusy, onClick: confirmDiscard }, t("confirmDiscard"))
        ) : null,
        loading && !catalog ? h("p", { className: "bs-section-copy", style: { marginTop: "18px" } }, t("loading")) : null,
        error ? h("div", { className: "bs-page-error", role: "alert" },
          h("div", null, `${t("loadError")}：${error}`),
          h("button", { className: "bs-button bs-button-secondary", type: "button", style: { marginTop: "10px" }, onClick: () => reloadCatalog(), disabled: operationBusy }, t("reload"))
        ) : null,
        catalog ? roleSection : null,
        imagePending ? h("div", { className: "bs-page-error", role: "alert" }, t("realImagePending"),
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: busy || uploadBusy, onClick: () => attachPendingImage(true, true) }, t("realImageCheck")),
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: busy || uploadBusy, onClick: () => attachPendingImage(true) }, t("realImageRetry")),
          h("button", { type: "button", className: "bs-button bs-button-secondary", disabled: busy || uploadBusy, onClick: () => {
            if (!window.confirm(t("realImageDiscardConfirm"))) return;
            pendingImage.current = null; setImagePending(false); setStagedImage(null); setFeedback(null);
          } }, t("realImageDiscard"))) : null,
        unknown && selectedId !== NEW_ROLE ? h("div", { role: "alert" }, t("publicSaveUnknown"), h("button", { type: "button", disabled: busy, onClick: readSavedOperation }, t("publicReadOperation"))) : null,
        feedback ? h("div", { className: `bs-feedback${feedback.isError ? " is-error" : ""}`, role: feedback.isError ? "alert" : "status" }, feedback.text) : null
      );
    }

    const resourceTerminal = receipt => ['COMPLETED', 'FAILED', 'CANCELLED'].includes(receipt?.state);
    const resourceOperationView = kind => ({ root: 'resource-operation', cache: 'resource-cache-operation', pack: 'resource-pack-operation' })[kind];
    function createResourceClient(getAccess) {
      const check = owner => {
        const current = getAccess();
        if (!current.allowed || !owner?.ownerKey || current.ownerKey !== owner.ownerKey || current.generation !== owner.generation)
          throw new Error('MEMBER_CHANGED');
      };
      const request = async (owner, view, input, action, signal) => {
        check(owner);
        const control = new AbortController(), timer = setTimeout(() => control.abort(), 15000);
        try {
          const response = await fetch(ROUTE + (action ? '' : '?' + new URLSearchParams({ view, input: JSON.stringify(input ?? {}) })), {
            credentials: 'same-origin', cache: 'no-store', signal: signal ? AbortSignal.any([signal, control.signal]) : control.signal,
            ...(action ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resourceAction: action, input }) } : {})
          });
          const body = await response.json(); check(owner);
          if (!response.ok || body.ok !== true || !Object.hasOwn(body, 'data')) throw new Error(body.error?.code ?? 'RESOURCE_READ_FAILED');
          return body.data;
        } finally { clearTimeout(timer); }
      };
      return { read: (owner, view, input, signal) => request(owner, view, input, null, signal),
        mutate: (owner, action, input) => request(owner, null, input, action) };
    }
    function ResourcePanel({ resourceClient, owner, roleSession, active, t }) {
      const session = roleSession ?? {};
      const [data, setData] = React.useState({}), [errors, setErrors] = React.useState({});
      const [loading, setLoading] = React.useState(false), [busy, setBusy] = React.useState(null);
      const [operations, setOperations] = React.useState(session.resourceOperations ?? {});
      const [query, setQuery] = React.useState(''), [search, setSearch] = React.useState('');
      const [filters, setFilters] = React.useState({}), [cursor, setCursor] = React.useState(null), [history, setHistory] = React.useState([]);
      const [selected, setSelected] = React.useState(null), [quota, setQuota] = React.useState(512);
      const alive = React.useRef(true), lock = React.useRef(null), readVersion = React.useRef(0);
      const operationRef = React.useRef(operations);
      React.useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; readVersion.current++; }; }, []);
      const remember = (kind, receipt) => {
        if (!alive.current) return;
        const next = { ...operationRef.current, [kind]: receipt };
        operationRef.current = next; session.resourceOperations = next; setOperations(next);
      };
      const read = typeof resourceClient?.read === 'function', write = typeof resourceClient?.mutate === 'function';
      const refresh = async () => {
        if (!read || !alive.current) return;
        const version = ++readVersion.current; setLoading(true);
        const entries = await Promise.all(['capabilities', 'summary', 'cache', 'packs'].map(async key => {
          try { return [key, await resourceClient.read(owner, 'resource-' + key, {})]; }
          catch (error) { return [key, undefined, error.message]; }
        }));
        if (!alive.current || version !== readVersion.current) return;
        const next = {}, failed = {};
        for (const [key, value, error] of entries) { if (error) failed[key] = error; else next[key] = value; }
        setData(next); setErrors(failed); setLoading(false);
        if (next.cache) setQuota(next.cache.quotaMiB);
      };
      React.useEffect(() => { if (active) void refresh(); }, [active]);
      const summary = data.summary;
      const listKey = publicKey([summary?.rootId, summary?.revision, search, filters, cursor]);
      const [page, setPage] = React.useState(null);
      React.useEffect(() => {
        if (!active || !read || !summary) return;
        const control = new AbortController(); let current = true;
        void resourceClient.read(owner, 'resource-list', { rootId: summary.rootId, revision: summary.revision,
          query: search, filters, sort: 'source', pageSize: 24, ...(cursor ? { cursor } : {}) }, control.signal)
          .then(value => { if (current) setPage({ key: listKey, value }); })
          .catch(error => { if (current) setPage({ key: listKey, error: error.message }); });
        return () => { current = false; control.abort(); };
      }, [active, listKey]);
      const currentPage = page?.key === listKey ? page : null;
      const caps = data.capabilities;
      const allowed = kind => read && write && (kind === 'root' ? caps?.localCatalog === true
        : kind === 'cache' ? caps?.persistentCache === true && caps?.cacheOperationReceipts === true : !!caps);
      const pending = kind => operationRef.current[kind] && !resourceTerminal(operationRef.current[kind]);
      const action = async (kind, name, input, existing = false) => {
        if (!alive.current || lock.current || !allowed(kind) || (!existing && pending(kind))) return;
        const original = operationRef.current[kind];
        if (existing && (original?.cancellationRequested || !['PENDING', 'RUNNING'].includes(original?.state))) return;
        const operationId = existing ? original?.operationId : crypto.randomUUID();
        if (!operationId) return;
        const base = { ...(existing ? original : {}), operationId, action: name, state: 'PENDING',
          ...(name.endsWith('cancel') ? { cancellationRequested: true } : {}) };
        // Keep the original ID before admission; transport failures remain UNKNOWN, never a retry.
        lock.current = kind; setBusy(kind); remember(kind, base);
        try {
          const receipt = await resourceClient.mutate(owner, name, { ...input, operationId });
          if (!alive.current) return;
          if (receipt?.operationId !== operationId || typeof receipt.state !== 'string') throw new Error('RESOURCE_OUTCOME_UNKNOWN');
          remember(kind, { ...base, ...receipt });
          if (resourceTerminal(receipt)) await refresh();
        } catch (error) { remember(kind, { ...base, state: 'UNKNOWN', errorCode: error.message }); }
        finally { lock.current = null; if (alive.current) setBusy(null); }
      };
      const reconcile = async kind => {
        const original = operationRef.current[kind];
        if (!read || !original?.operationId || lock.current || !alive.current) return;
        lock.current = kind; setBusy(kind);
        try {
          const receipt = await resourceClient.read(owner, resourceOperationView(kind), { operationId: original.operationId });
          if (!alive.current) return;
          if (receipt?.operationId !== original.operationId || typeof receipt.state !== 'string') throw new Error('RESOURCE_OUTCOME_UNKNOWN');
          remember(kind, { ...original, ...receipt });
          if (resourceTerminal(receipt)) await refresh();
        } catch (error) { remember(kind, { ...original, errorCode: error.message }); }
        finally { lock.current = null; if (alive.current) setBusy(null); }
      };
      const button = (label, enabled, onClick, reason) => h('button', { type: 'button', className: 'bs-button bs-button-secondary',
        disabled: !active || !!busy || !enabled, title: !enabled ? t(reason ?? 'resourceMethodMissing') : undefined, onClick }, t(label));
      const operation = kind => operations[kind] ? h('div', { className: 'bs-resource-operation', role: 'status' },
        h('p', null, t('resourceState_' + (['PENDING','RUNNING','CANCEL_REQUESTED','PAUSE_REQUESTED','PAUSED','RECOVERY_REQUIRED','COMPLETED','CANCELLED','FAILED'].includes(operations[kind].state) ? operations[kind].state : 'UNKNOWN'))),
        h('code', null, operations[kind].operationId),
        operations[kind].progress ? h('p', null, operations[kind].progress.completed + ' / ' + (operations[kind].progress.total ?? '—')) : null,
        operations[kind].errorCode ? h('p', { role: 'alert' }, operations[kind].errorCode) : null,
        button('resourceCheck', read, () => void reconcile(kind)),
        kind === 'root' && pending(kind) ? button(operations.root.cancellationRequested ? 'resourceCancelling' : 'resourceCancel',
          allowed('root') && ['PENDING','RUNNING'].includes(operations.root.state) && !operations.root.cancellationRequested,
          () => void action('root', 'root-cancel', {}, true)) : null) : null;
      const changeFilters = next => { setFilters(next); setCursor(null); setHistory([]); setSelected(null); };
      const chosen = selected?.key === listKey ? selected.item : null;
      const imageOf = item => item.images?.find(image => item.matchedAssetIds?.includes(image.assetId)) ?? item.images?.[0];
      const preview = (image, priority) => image?.available ? h(PublicImage, { source: 'LOCAL_RESOURCE',
        reference: { rootId: summary.rootId, revision: summary.revision, assetId: image.assetId, contentSha256: image.contentSha256 },
        previewScope: publicKey([owner.ownerKey, owner.generation]), active, priority, t })
        : h('span', { className: 'bs-public-image-missing' }, t('roleImageMissing'));
      return h('section', { className: 'bs-resource-panel bs-role-scroll', 'aria-label': t('localResources') },
        h('header', { className: 'bs-section-head' }, h('h3', null, t('localResources')), button('reload', read && !loading, () => void refresh())),
        h('p', { className: 'bs-section-copy' }, t('resourceBoundary')),
        !read || !write ? h('p', { role: 'status' }, t('resourceMethodMissing')) : null,
        loading ? h('p', { role: 'status' }, t('loading')) : null,
        ...Object.entries(errors).map(([key, error]) => h('p', { key, role: 'alert' }, t('resourceReadFailed') + ': ' + error)),
        h('section', { className: 'bs-resource-section' }, h('h4', null, t('resourceRoot')),
          h('p', null, summary ? summary.groupCount + ' ' + t('resourceGroups') + ' · ' + summary.assetCount + ' ' + t('resourceImages') : t('resourceNoRoot')),
          h('div', { className: 'bs-resource-actions' },
            button('resourceConnect', allowed('root') && caps.nativePickerAvailable && !pending('root'), () => void action('root', 'root-start', { action: 'register' }), 'resourcePickerMissing'),
            button('resourceRescan', allowed('root') && !!summary && !pending('root'), () => void action('root', 'root-start', { action: 'rescan', rootId: summary.rootId })),
            button('resourceRelocate', allowed('root') && caps.nativePickerAvailable && !!summary && !pending('root'), () => void action('root', 'root-start', { action: 'relocate', rootId: summary.rootId }), 'resourcePickerMissing'),
            button('resourceDisconnect', allowed('root') && !!summary && !pending('root'), () => void action('root', 'root-start', { action: 'disconnect', rootId: summary.rootId }))),
          caps && !caps.nativePickerAvailable ? h('p', { role: 'status' }, t('resourcePickerMissing')) : null, operation('root')),
        summary ? h('section', { className: 'bs-resource-section' },
          h('form', { className: 'bs-resource-actions', onSubmit: event => { event.preventDefault(); setSearch(query.normalize('NFKC').trim()); setCursor(null); setHistory([]); setSelected(null); } },
            h('input', { className: 'bs-input', type: 'search', value: query, maxLength: 200, 'aria-label': t('resourceSearch'), placeholder: t('resourceSearch'), onChange: event => setQuery(event.target.value) }),
            h('button', { type: 'submit', className: 'bs-button bs-button-secondary' }, t('resourceSearchButton'))),
          h('div', { className: 'bs-resource-actions' }, ...['gender','age','country','occupation','temperament'].map(key =>
            h('select', { className: 'bs-input', key, 'aria-label': t('resourceFilter_' + key), value: filters[key] ?? '',
              onChange: event => changeFilters({ ...filters, [key]: event.target.value || null }) },
              h('option', { value: '' }, t('resourceFilter_' + key)), ...(currentPage?.value?.facets?.[key] ?? []).filter(value => typeof value === 'string').map(value => h('option', { key: value, value }, value))))),
          currentPage?.error ? h('p', { role: 'alert' }, currentPage.error) : null,
          !currentPage ? h('p', { role: 'status' }, t('loading')) : null,
          h('ul', { className: 'bs-resource-grid' }, ...(currentPage?.value?.items ?? []).map(item => h('li', { key: item.groupId },
            h('button', { type: 'button', className: 'bs-library-select', onClick: () => setSelected({ key: listKey, item }) },
              h('div', { className: 'bs-library-portrait' }, preview(imageOf(item))), h('strong', null, item.name), h('code', null, imageOf(item)?.assetId ?? item.groupId))))),
          h('div', { className: 'bs-resource-actions' },
            button('publicPrevious', history.length > 0, () => { setCursor(history.at(-1)); setHistory(history.slice(0, -1)); setSelected(null); }),
            h('span', null, currentPage?.value?.total ?? '—'),
            button('resourceNextPage', !!currentPage?.value?.nextCursor, () => { setHistory([...history, cursor]); setCursor(currentPage.value.nextCursor); setSelected(null); })),
          chosen ? h('section', { className: 'bs-resource-detail' }, h('h4', null, chosen.name),
            h('div', { className: 'bs-resource-grid' }, ...chosen.images.slice((selected.imagePage ?? 0) * 24, ((selected.imagePage ?? 0) + 1) * 24).map(image => h('div', { key: image.assetId }, preview(image, 3), h('code', null, image.assetId)))),
            chosen.images.length > 24 ? h('div', { className: 'bs-resource-actions' },
              button('resourcePreviousImages', (selected.imagePage ?? 0) > 0, () => setSelected({ ...selected, imagePage: selected.imagePage - 1 })),
              button('resourceNextImages', ((selected.imagePage ?? 0) + 1) * 24 < chosen.images.length, () => setSelected({ ...selected, imagePage: (selected.imagePage ?? 0) + 1 }))) : null,
            h('p', null, t('resourceLocalSaveUnavailable'))) : null) : null,
        h('section', { className: 'bs-resource-section' }, h('h4', null, t('resourceCache')),
          data.cache ? h('dl', { className: 'bs-library-facts' }, ...['occupiedBytes','usedBytes','reclaimableBytes','unknownScopeBytes'].flatMap(key => [
            h('dt', { key: key + '-label' }, t('resource_' + key)), h('dd', { key }, formatBytes(data.cache[key]))])) : null,
          h('div', { className: 'bs-resource-actions' },
            h('select', { className: 'bs-input', 'aria-label': t('resourceQuota'), value: quota, disabled: !!busy || !!pending('cache'),
              onChange: event => setQuota(Number(event.target.value)) }, ...[256,512,1024].map(value => h('option', { key: value, value }, value + ' MiB'))),
            button('resourceSetQuota', allowed('cache') && !pending('cache'), () => void action('cache', 'cache-quota', { quotaMiB: quota })),
            button('resourceClear', allowed('cache') && !pending('cache'), () => void action('cache', 'cache-clear', {}))), operation('cache')),
        h('section', { className: 'bs-resource-section' }, h('h4', null, t('resourcePacks')),
          h('p', null, t(caps?.extensionPackSourceConnected ? 'resourcePackCatalogMissing' : 'resourcePackSourceMissing')),
          button('resourceInstall', false, undefined, 'resourcePackCatalogMissing'),
          ...(data.packs?.items ?? []).map(pack => h('div', { key: pack.packId }, h('p', null, pack.packId + ' · ' + pack.version),
            button('resourceUninstall', allowed('pack') && !pending('pack'), () => void action('pack', 'pack-uninstall', { packId: pack.packId, version: pack.version })))),
          operation('pack')));
    }

    function DramaPage(props) {
      const access = props.useMemberAccess(value => value);
      const request = props.useRoleNavigation ? props.useRoleNavigation(value => value) : null;
      return access.allowed ? h(PreviewScopeContext.Provider, { value: JSON.stringify([access.ownerKey, access.generation]) }, h(DramaTabs, {
        ...props, owner: access, roleSession: props.getRoleSession?.(access.ownerKey), navigation: request?.target ?? props.navigation,
        navigationAccepted: request !== null, key: JSON.stringify([access.ownerKey, access.generation]) }))
        : h("p", { role: "status" }, props.t("memberUnavailable"));
    }

    function DramaTabs(props) {
      const { t, renderSlot, openSection, navigation } = props;
      const [tab, setTab] = React.useState("characterLibrary");
      const id = React.useId();
      const tabs = ["characterLibrary", "videoModels", "localResources"];
      const openRoleSection = (section, target) => section === "models" ? setTab("videoModels") : openSection(section, target);
      React.useEffect(() => {
        if (navigation?.roleId) setTab('characterLibrary');
        else if (navigation?.draftId) setTab('generationPlan');
        else if (navigation?.tab === 'videoModels') setTab('videoModels');
      }, [navigation]);
      return h("section", { className: "bs-character-page bs-character-main" },
        h("header", { className: "bs-drama-header" },
        h("div", { className: "bs-drama-tabs", role: "tablist", "aria-label": t("title") },
          tabs.map(key => h("button", { key, type: "button", role: "tab", id: id + "-" + key,
            "aria-controls": id + "-" + key + "-panel", "aria-selected": key === tab,
            tabIndex: key === tab ? 0 : -1, onClick: () => setTab(key),
            onKeyDown: event => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
                (tabs.indexOf(key) + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
              setTab(tabs[next]); document.getElementById(id + "-" + tabs[next])?.focus();
            }
          }, t(key)))),
        h("button", { type: "button", className: "bs-button bs-return-workspace", onClick: props.returnWorkspace }, t("returnWorkspace"))),
        h("div", { className: "bs-drama-panel", role: "tabpanel", id: id + "-characterLibrary-panel",
          "aria-labelledby": id + "-characterLibrary", hidden: tab !== "characterLibrary" }, h(CharacterPage, { ...props, openSection: openRoleSection, active: tab === "characterLibrary" })),
        h("div", { className: "bs-drama-panel", role: "tabpanel", id: id + "-videoModels-panel", "aria-labelledby": id + "-videoModels", hidden: tab !== "videoModels" },
          renderSlot("settings.characters.videoModels", { active: tab === "videoModels", openSection: openRoleSection })
            || h("p", { className: "bs-section-copy", role: "status" }, t("videoModelsUnavailable"))),
        h("div", { className: "bs-drama-panel", role: "tabpanel", id: id + "-localResources-panel", "aria-labelledby": id + "-localResources", hidden: tab !== "localResources" },
          h(ResourcePanel, { ...props, active: tab === "localResources" })),
        tab === "generationPlan" ? h("section", { className: "bs-role-scroll", role: "region", "aria-label": t("generationPlan") },
          renderSlot("settings.characters.plan", { view: "plan", active: true, openSection: openRoleSection, navigation })) : null);
    }

    const inject = ["slots", "locale", "remote", "remote.credentials", "uiWorkspace", "layout"];

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NAMESPACE, { zh, en }), "baishang-character-settings: locale");
      const roleAI = createRoleAI(ctx);
      const roleNavigation = createSnapshotStore({ target: undefined });
      // In-memory owner partition retains unresolved operations when this panel unmounts.
      const roleSessions = new Map();
      const getRoleSession = ownerKey => {
        if (!roleSessions.has(ownerKey)) roleSessions.set(ownerKey, {});
        return roleSessions.get(ownerKey);
      };
      const resourceClient = createResourceClient(() => ctx.uiWorkspace.directoryAccess.getSnapshot());
      const registerLeaveGuard = guard => {
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        return ctx.layout.registerNavigationGuard(() => {
          const current = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!current.allowed || current.ownerKey !== access.ownerKey || current.generation !== access.generation) return true;
          return guard();
        });
      };
      const openSection = (id, target) => ctx.emit('settings/open-section', id, target);
      ctx.effect(() => ctx.on('settings/open-section', (id, target, onAccepted) => {
        if (id !== 'characters' || !ctx.uiWorkspace.directoryAccess.getSnapshot().allowed) return;
        if (!ctx.layout.selectPanel('characters')) return;
        roleNavigation.set({ target });
        onAccepted?.();
      }), 'character main navigation');
      ctx.effect(() => {
        let access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        return ctx.uiWorkspace.directoryAccess.subscribe(() => {
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!next.allowed || next.ownerKey !== access.ownerKey || next.generation !== access.generation) roleNavigation.set({ target: undefined });
          access = next;
        });
      }, 'character main member navigation');
      ctx.inject(['sessions', 'uiConversation', 'conversation'], scope => {
        scope.effect(() => scope.uiConversation.events.register(roleAIDefinition), 'character role AI event projection');
        scope.effect(() => scope.uiConversation.views.register(roleAIView), 'character role AI view projection');
        scope.effect(() => roleAI.attach({ sessions: scope.sessions, uiConversation: scope.uiConversation,
          conversation: scope.conversation, workspace: ctx.uiWorkspace }), 'character role AI lifecycle');
      });
      ctx.slots.inject("main", () => ctx.slots.register({
        name: "main",
        key: "characters",
        locale: NAMESPACE,
        children: { "settings.characters.videoModels": { kind: "single", scope: "root" }, "settings.characters.plan": { kind: "single", scope: "root" }, "settings.characters.conversation": { kind: "single", scope: "session" } },
        inject: () => ({ openSection, registerLeaveGuard, resourceClient, getRoleSession, returnWorkspace: () => ctx.layout.selectPanel(null),
          roleAI: { open: roleAI.open, close: roleAI.close, setScope: roleAI.setScope,
          reconcile: roleAI.reconcile, retryRelease: roleAI.retryRelease },
          hooks: { memberAccess: ctx.uiWorkspace.directoryAccess, roleAI: roleAI.state, roleNavigation } })
      }, DramaPage));
      ctx.slots.inject('settings.characters.conversation', () => ctx.slots.register({
        name: 'settings.characters.conversation',
      }, RoleConversation));
      const providerSave = createProviderSave(ctx);
      ctx.effect(() => {
        let access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const stop = ctx.uiWorkspace.directoryAccess.subscribe(() => {
          const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
          if (!next.allowed || next.ownerKey !== access.ownerKey || next.generation !== access.generation) providerSave.clearPausedKey();
          access = next;
        });
        return () => { stop(); providerSave.clearPausedKey(); };
      }, 'video provider paused key lifetime');
      ctx.slots.inject("settings.characters.videoModels", () => ctx.slots.register({
        name: "settings.characters.videoModels", id: "baishang-video-providers", locale: NAMESPACE,
        inject: () => ({ providerSave, registerLeaveGuard, openSection,
          hooks: { memberAccess: ctx.uiWorkspace.directoryAccess } })
      }, VideoProviderSection));
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
