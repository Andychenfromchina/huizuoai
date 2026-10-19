import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Existing provider editor over the original-operation settings save contract. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DeepSeekModelsEditor, modelDrafts, validateDeepSeekModels, } from "./DeepSeekModelsEditor.js";
import { useProviderSave } from "./useProviderSave.js";
import { apiKeyFailure } from "./apiKey.js";
import { EditorFooter } from "./EditorFooter.js";
import { ModelListEditor } from "./ModelListEditor.js";
import { isManagedProvider, protocolChoices } from "./store.js";
import { protocolLabel } from "./protocol-label.js";
import styles from './ModelsSection.module.css';
/** A user-section subtree as a plain draft object (absent → empty). */
function draftAt(schema, namespace, path) {
    const subtree = schema.getPath(namespace.user, path);
    if (typeof subtree !== 'object' || subtree === null || Array.isArray(subtree))
        return {};
    return structuredClone(Object.fromEntries(Object.entries(subtree).filter(([key]) => ['baseURL', 'displayName', 'api', 'models'].includes(key))));
}
/** Reapply only the editor's changed fields over a freshly read namespace. */
function refreshedDraft(schema, namespace, path, ops) {
    let user = namespace.user && typeof namespace.user === 'object' && !Array.isArray(namespace.user) ? namespace.user : {};
    for (const op of ops)
        user = op.op === 'set' ? schema.setPath(user, op.path, op.value) : schema.deletePath(user, op.path);
    return draftAt(schema, { ...namespace, user: user }, path);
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
export function pathOps(base, before, after) {
    const previous = typeof before === 'object' && before !== null && !Array.isArray(before)
        ? before
        : {};
    const ops = [];
    for (const [key, value] of Object.entries(after)) {
        if (JSON.stringify(previous[key]) === JSON.stringify(value))
            continue;
        ops.push({ op: 'set', path: [...base, key], value: value });
    }
    for (const key of Object.keys(previous)) {
        if (!(key in after))
            ops.push({ op: 'unset', path: [...base, key] });
    }
    return ops;
}
/** The editor layout the owning namespace selects. */
function layoutOf(ns) {
    if (ns === 'llm-deepseek')
        return 'deepseek';
    if (ns === 'llm-pi-ai')
        return 'pi-ai';
    return 'unknown';
}
/** The credential reference this profile resolves keys through. */
function refFor(schema, namespace, path, _provider) {
    const profile = schema.getPath(namespace.value, path);
    const named = typeof profile === 'object' && profile !== null
        ? profile.apiKeyEnv
        : undefined;
    return typeof named === 'string' && named.length > 0 ? named : undefined;
}
/**
 * Render one provider's editing card.
 * @param props - the addressed profile plus wire faces and copy.
 * @returns the editor card.
 */
export function ProviderEditor(props) {
    // Preserve the same Host capability used by the list, add and deletion guards.
    if (isManagedProvider(props)) {
        const rows = modelDrafts(props.schema.getPath(props.namespace.value, [...props.settingsPath, 'models']));
        return _jsxs("div", { className: styles['editor'], children: [_jsx("div", { className: styles['editorHeader'], children: _jsx("span", { className: styles['editorTitle'], children: props.displayName }) }), _jsx("p", { className: styles['advancedHint'], children: props.t('managedDescription') }), _jsx("dl", { children: rows.map((model, index) => _jsxs("div", { className: styles['field'], children: [_jsx("dt", { children: typeof model.name === 'string' ? model.name : props.t('model') }), _jsx("dd", { children: typeof model.id === 'string' ? model.id : '' })] }, index)) }), _jsx("button", { type: "button", className: styles['secondaryButton'], onClick: () => props.onClose(false), children: props.t('close') })] });
    }
    return _jsx(EditableProviderEditor, { ...props });
}
function EditableProviderEditor(props) {
    const { schema, settingsPath, operations, t } = props;
    const [recoveredNamespace, setNamespace] = useState();
    const namespace = recoveredNamespace ?? props.namespace;
    const [keyDraft, setKeyDraft] = useState('');
    const keyDraftVersion = useRef(0);
    const changeKeyDraft = (value) => { keyDraftVersion.current++; setKeyDraft(value); };
    const save = useProviderSave(operations, JSON.stringify([namespace.ns, settingsPath]), t, (fresh, row) => {
        setNamespace(fresh);
        setCommittedOriginal(schema.getPath(fresh.user, settingsPath) === undefined ? undefined : draftAt(schema, fresh, settingsPath));
        setExpectedRevision(fresh.revision);
        setDraft(refreshedDraft(schema, fresh, settingsPath, row.request.ops));
        setFailure(undefined);
    }, {
        namespace: props.namespace.ns,
        onFresh: fresh => {
            setDraft(current => refreshedDraft(schema, fresh, settingsPath, pathOps(settingsPath, committedOriginal, current)));
            setNamespace(fresh);
            setCommittedOriginal(schema.getPath(fresh.user, settingsPath) === undefined ? undefined : draftAt(schema, fresh, settingsPath));
            setExpectedRevision(fresh.revision);
        },
        onOwnerChanged: () => { changeKeyDraft(''); setDraft({}); setKeyState(undefined); setFailure(undefined); },
    });
    const [draft, setDraft] = useState(() => save.record?.phase === 'rejectedClosed'
        ? refreshedDraft(schema, namespace, settingsPath, save.record.request.ops) : save.restoredDraft ?? draftAt(schema, namespace, settingsPath));
    const [keyState, setKeyState] = useState(undefined);
    const busy = save.busy;
    const [listBusy, setListBusy] = useState(false);
    const { onBusyChange } = props;
    useEffect(() => { onBusyChange?.(busy || listBusy); }, [busy, listBusy, onBusyChange]);
    const [failure, setFailure] = useState(undefined);
    const [committedOriginal, setCommittedOriginal] = useState(() => schema.getPath(namespace.user, settingsPath) === undefined ? undefined : draftAt(schema, namespace, settingsPath));
    const [expectedRevision, setExpectedRevision] = useState(() => namespace.revision);
    const root = useMemo(() => schema.rehydrate(namespace.schema), [namespace.schema, schema]);
    const node = useMemo(() => schema.nodeAtPath(root, settingsPath), [root, schema, settingsPath]);
    const fallback = schema.getPath(namespace.value, settingsPath);
    const disabled = props.readOnly || save.disabled;
    const layout = layoutOf(namespace.ns);
    const keyRef = refFor(schema, namespace, settingsPath, props.provider);
    // The same schema read the create card makes, so the choices offered here
    // and there cannot drift apart: both come from the adapter's own `Config`.
    // Only the pi-ai layout has a per-route protocol for the read to find, and
    // it rehydrates the whole section schema, so the other layouts skip it.
    const protocols = useMemo(() => layout === 'pi-ai' ? protocolChoices(namespace, schema) : [], [layout, namespace, schema]);
    useEffect(() => {
        let stale = false;
        setKeyState(undefined);
        // The key state is a placeholder hint, not a precondition for editing: a
        // refused describe leaves the card without the "already configured" hint.
        if (!keyRef || !save.accessReady || !operations.providerSave)
            return;
        let owner;
        try {
            owner = operations.providerSave.capture();
        }
        catch {
            return;
        }
        void operations.describeCredential(keyRef).then((described) => {
            if (stale)
                return;
            try {
                operations.providerSave.check(owner);
            }
            catch {
                return;
            }
            setKeyState(described);
        });
        return () => { stale = true; };
    }, [operations, keyRef, save.accessReady, save.ownerGeneration]);
    const stringAt = (source, key) => {
        const value = schema.getPath(source, [key]);
        return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
    };
    const setField = (key, next) => {
        // A value of nothing but whitespace is cleared, not stored: `stringAt`
        // already reports it as absent, so the field would otherwise render empty
        // while the draft still carried the spaces into `cordis.patch.yml`, where
        // both adapters would accept that non-empty string as a real value.
        const value = next === undefined || next.trim().length === 0 ? undefined : next;
        setDraft(current => value === undefined
            ? schema.deletePath(current, [key])
            : schema.setPath(current, [key], value));
    };
    // The model list is validated by the same per-row checker for both families,
    // so a bad row is named by its position rather than by a blanket message.
    const modelFailure = validateDeepSeekModels(schema.getPath(draft, ['models']));
    const keyFailure = apiKeyFailure(keyDraft);
    // What a probe or a write must carry: the typed key with paste whitespace
    // removed. A blank field yields an empty string, which both call sites read
    // as "no key supplied" rather than as a key — that is how a card whose
    // provider already has a stored key is edited without re-entering it.
    const keyValue = keyDraft.trim();
    const credentialRequiredFailure = props.credentialRequired === true
        && keyDraft.length > 0 && keyValue.length === 0
        ? 'keyRequired'
        : undefined;
    const shownKeyFailure = credentialRequiredFailure ?? keyFailure;
    // What the form currently shows, which is what an interrogation must ask:
    // an edited-but-unsaved endpoint, and a key typed but not yet stored.
    const probeApi = stringAt(draft, 'api') ?? stringAt(fallback, 'api');
    const probeBaseURL = stringAt(draft, 'baseURL') ?? stringAt(fallback, 'baseURL');
    const probe = {
        settingsNs: namespace.ns,
        // Naming the route lets an adapter that already describes it answer from
        // its own registry — better metadata, no network call, no endpoint needed.
        provider: props.provider,
        ...probeBaseURL === undefined ? {} : { baseURL: probeBaseURL },
        ...probeApi === undefined ? {} : { api: probeApi },
        ...keyValue.length === 0 ? {} : { apiKey: keyValue },
    };
    /**
     * The write for this card, or a failure message. Every edit travels as
     * path ops against the STORED section: the draft comes from the redacted
     * descriptor, so a wholesale replace rebuilt from it could delete fields
     * outside the card. Ops name only the fields this card can see.
     */
    const applyOnce = async () => {
        const ns = namespace.ns;
        const next = Object.fromEntries(Object.entries(draft).filter(([key]) => key !== 'apiKeyEnv'));
        if (props.credentialOnly !== true) {
            // The same checker gates the submit button, so a card cannot reach this
            // with a bad row; it stays because the schema check below would refuse
            // the write with a message naming a path instead of the row, and because
            // nothing but this function decides what is written.
            const failure = validateDeepSeekModels(schema.getPath(next, ['models']));
            /* v8 ignore next 3 -- unreachable from the card: the same failure disables submit */
            if (failure !== undefined) {
                return `${t('model')} ${String(failure.index + 1)}: ${t(failure.key)}`;
            }
        }
        /* v8 ignore next -- apply is only reachable from the rendered card, which required a resolved node */
        if (props.credentialOnly !== true && node !== undefined && settingsPath.length === 0) {
            const sectionError = schema.validate(node, next);
            if (sectionError !== undefined)
                return sectionError;
        }
        const materializesNativeProfile = layout === 'pi-ai'
            && fallback === undefined
            && committedOriginal === undefined
            && Object.keys(next).length === 0;
        const ops = props.credentialOnly === true
            ? []
            : materializesNativeProfile
                ? [{ op: 'set', path: [...settingsPath], value: {} }]
                : pathOps(settingsPath, committedOriginal, next).filter(op => op.path.at(-1) !== 'apiKeyEnv');
        const submittedVersion = keyDraftVersion.current;
        await save.start({ ns, settingsPath: [...settingsPath], ops, expectedRevision, rotateCredential: keyValue.length > 0 }, next, keyValue, () => {
            if (keyDraftVersion.current === submittedVersion)
                changeKeyDraft('');
        });
        return undefined;
    };
    const apply = async () => {
        if (disabled)
            return;
        setFailure(undefined);
        const failure = await applyOnce();
        if (failure !== undefined)
            setFailure(failure);
    };
    if (node === undefined) {
        // A directory entry addressing a position its schema cannot resolve is a
        // host-side inconsistency; showing it beats a blank card.
        return _jsxs("p", { className: styles['error'], children: [props.provider, ": ", props.t('settingsPathUnresolvable')] });
    }
    // Existing references are immutable; a new key always gets a new Host reference.
    /**
     * The catalog beneath the user layer: what the composition entry pinned, or
     * else the schema default that `resolve` would supply. The effective value
     * cannot answer this — it still carries the stored override until the unset
     * is applied, so reading it would echo that override straight back the
     * moment reset drops it, leaving the rows unchanged until a reload.
     */
    const inheritedModels = () => {
        const pinned = schema.getPath(namespace.base, [...settingsPath, 'models']);
        return pinned ?? schema.nodeAtPath(root, [...settingsPath, 'models'])?.meta.default;
    };
    /**
     * The curated fields of one known adapter family. The family arrives
     * narrowed so the per-family branches below are total: an unknown namespace
     * renders the hint instead and never reaches this body.
     */
    const curatedFields = (family) => {
        // What a hand-declared route names for itself and nothing else can supply.
        // A whole-section `llm-deepseek` profile is a composition fact with no
        // per-route identity for its schema to carry, hence the family test.
        const ownsIdentity = family === 'pi-ai' && props.declared === true;
        const customModels = schema.getPath(draft, ['models']);
        const modelsOverridden = schema.hasPath(draft, ['models']);
        const models = modelDrafts(modelsOverridden ? customModels : inheritedModels());
        const defaultContextWindow = schema.getPath(fallback, ['defaultContextWindow']);
        const defaultMaxTokens = schema.getPath(fallback, ['maxTokens']);
        const defaultInput = schema.getPath(fallback, ['defaultInput']);
        const keyPlaceholder = keyState?.configured === true && props.credentialRequired !== true
            ? t('keyStored')
            : family === 'pi-ai' ? t('keyPlaceholderNative') : t('keyPlaceholder');
        /** What both family editors take: the rows, whose layer owns them, and the two writes. */
        const catalogProps = {
            models,
            overridden: modelsOverridden,
            t,
            disabled,
            onChange: (next) => {
                setDraft(current => schema.setPath(current, ['models'], next));
            },
            onReset: () => { setDraft(current => schema.deletePath(current, ['models'])); },
        };
        return (_jsxs(_Fragment, { children: [_jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('keyInput') }), _jsx("input", { className: styles['input'], type: "password", autoComplete: "new-password", value: keyDraft, placeholder: keyPlaceholder, "aria-label": t('keyInput'), "aria-invalid": shownKeyFailure !== undefined, required: props.credentialRequired === true, autoFocus: props.autoFocusCredential === true, disabled: disabled, onChange: (event) => { changeKeyDraft(event.target.value); } }), shownKeyFailure === undefined ? null : _jsx("p", { className: styles['error'], children: t(shownKeyFailure) })] }), props.credentialOnly === true ? null : _jsxs("details", { className: styles['customized'], children: [_jsx("summary", { className: styles['customizedSummary'], children: t('customized') }), _jsxs("div", { className: styles['customizedBody'], children: [ownsIdentity
                                    ? (_jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('customDisplayName') }), _jsx("input", { className: styles['input'], type: "text", value: stringAt(draft, 'displayName') ?? '', 
                                                // What this route is called the moment the field is
                                                // cleared, which is the layer beneath the one this field
                                                // edits: a `cordis.yml` may pin a name for a route the
                                                // catalog does not ship, and only when nothing does is
                                                // the answer the route id. Reading the effective value
                                                // instead would echo the stored override back as the
                                                // thing clearing restores.
                                                placeholder: stringAt(schema.getPath(namespace.base, settingsPath), 'displayName')
                                                    ?? props.provider, "aria-label": t('customDisplayName'), disabled: disabled, onChange: (event) => { setField('displayName', event.target.value); } })] }))
                                    : null, _jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('baseUrl') }), _jsx("input", { className: styles['input'], type: "text", value: stringAt(draft, 'baseURL') ?? '', placeholder: family === 'deepseek'
                                                ? t('deepSeekBaseUrl')
                                                : stringAt(fallback, 'baseURL') ?? t('baseUrlDefault'), "aria-describedby": family === 'deepseek' ? `${props.provider}-endpoint-hint` : undefined, "aria-label": t('baseUrl'), disabled: disabled, onChange: (event) => {
                                                setField('baseURL', event.target.value === '' ? undefined : event.target.value);
                                            } }), family === 'deepseek' ? _jsx("span", { id: `${props.provider}-endpoint-hint`, className: styles['advancedHint'], children: t('deepSeekEndpointHint') }) : null] }), ownsIdentity
                                    ? (_jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('customApi') }), _jsxs("select", { className: `${styles['input']} ${styles['selectInput']}`, value: probeApi ?? '', "aria-label": t('customApi'), disabled: disabled, onChange: (event) => { setField('api', event.target.value); }, children: [probeApi === undefined ? _jsx("option", { value: "", children: t('customApiUnset') }) : null, protocols.map(choice => _jsx("option", { value: choice, children: protocolLabel(t, choice) }, choice))] })] }))
                                    : null, family === 'deepseek'
                                    ? (_jsx(DeepSeekModelsEditor, { ...catalogProps, defaultContextWindow: typeof defaultContextWindow === 'number'
                                            ? defaultContextWindow
                                            : undefined, defaultMaxTokens: typeof defaultMaxTokens === 'number' ? defaultMaxTokens : undefined }))
                                    : (_jsx(ModelListEditor, { ...catalogProps, catalogProvider: props.declared === true ? undefined : props.provider, defaultInput: Array.isArray(defaultInput) ? defaultInput : undefined, probe: probe, probeBlocked: keyFailure, operations: operations, onBusyChange: setListBusy }))] })] })] }));
    };
    return (_jsxs("div", { className: props.credentialOnly === true ? styles['addBlock'] : styles['editor'], children: [props.hideTitle === true
                ? null
                : (_jsxs("div", { className: styles['editorHeader'], children: [_jsx("span", { className: styles['editorTitle'], children: props.displayName }), props.provider !== props.displayName
                            ? _jsx("span", { className: styles['editorRoute'], children: props.provider })
                            : null] })), layout === 'unknown'
                ? _jsx("p", { className: styles['advancedHint'], children: `${t('advancedHint')} (${namespace.ns})` })
                : curatedFields(layout), _jsx("p", { className: styles['advancedHint'], children: t('saveNoVerification') }), save.controls, failure !== undefined ? _jsx("p", { className: styles['error'], children: failure }) : null, props.credentialOnly === true || modelFailure === undefined
                ? null
                : (_jsx("p", { className: styles['advancedHint'], children: `${t('model')} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}` })), _jsx(EditorFooter, { t: t, busy: busy, submitDisabled: disabled || layout === 'unknown'
                    || (props.credentialOnly !== true && modelFailure !== undefined)
                    || shownKeyFailure !== undefined
                    || (props.credentialRequired === true && keyValue.length === 0), submitLabelKey: props.submitLabelKey ?? 'apply', submitBusyLabelKey: props.submitBusyLabelKey ?? 'applying', ...props.cancelLabelKey === undefined ? {} : { cancelLabelKey: props.cancelLabelKey }, onCancel: () => { changeKeyDraft(''); save.cancel(); props.onClose(save.record?.phase === 'complete'); }, onSubmit: () => { void apply(); } })] }));
}
//# sourceMappingURL=ProviderEditor.js.map