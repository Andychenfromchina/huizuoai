import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Creates a hand-declared pi-ai provider through the Host prepare/write/activate contract. */
import { useEffect, useRef, useState } from 'react';
import { apiKeyFailure } from "./apiKey.js";
import { EditorFooter } from "./EditorFooter.js";
import { validateDeepSeekModels } from "./DeepSeekModelsEditor.js";
import { ModelListEditor } from "./ModelListEditor.js";
import { useProviderSave } from "./useProviderSave.js";
import { protocolLabel } from "./protocol-label.js";
import styles from './ModelsSection.module.css';
/** The settings namespace a hand-declared provider is written into. */
const NS = 'llm-pi-ai';
/** Route syntax shared with the existing provider directory. */
const ROUTE_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
function isHttpUrl(value) {
    try {
        const protocol = new URL(value).protocol;
        return protocol === 'http:' || protocol === 'https:';
    }
    catch {
        return false;
    }
}
/**
 * Render the custom-provider creation card.
 * @param props - existing routes, protocol choices, wire faces, and copy.
 * @returns the creation card.
 */
export function CustomProviderCard(props) {
    const { protocols, operations, t, onBusyChange } = props;
    const [refreshedTaken, setTaken] = useState(null);
    const taken = refreshedTaken ?? props.taken;
    const [keyDraft, setKeyDraft] = useState('');
    const keyDraftVersion = useRef(0);
    const changeKeyDraft = (value) => { keyDraftVersion.current++; setKeyDraft(value); };
    const refreshNamespace = (fresh) => {
        setOpenedAt(fresh.revision);
        const providers = fresh.value?.providers;
        setTaken(providers && typeof providers === 'object' ? Object.keys(providers) : []);
    };
    // The write is checked against the revision on which this draft was opened.
    const save = useProviderSave(operations, 'custom', t, fresh => {
        refreshNamespace(fresh);
        setFailure(undefined);
    }, {
        namespace: NS,
        onFresh: refreshNamespace,
        onOwnerChanged: () => {
            changeKeyDraft('');
            setRoute('');
            setDisplayName('');
            setBaseURL('');
            setProtocol('');
            setModels([]);
            setFailure(undefined);
        },
    });
    const restored = save.restoredDraft;
    const [openedAt, setOpenedAt] = useState(() => props.revision);
    const [route, setRoute] = useState(() => typeof restored?.route === 'string' ? restored.route : '');
    const [displayName, setDisplayName] = useState(() => typeof restored?.displayName === 'string' ? restored.displayName : '');
    const [baseURL, setBaseURL] = useState(() => typeof restored?.baseURL === 'string' ? restored.baseURL : '');
    const [protocol, setProtocol] = useState(() => typeof restored?.protocol === 'string' ? restored.protocol : protocols[0] ?? '');
    const [models, setModels] = useState(() => Array.isArray(restored?.models) ? restored.models : []);
    const busy = save.busy;
    const [listBusy, setListBusy] = useState(false);
    useEffect(() => { onBusyChange?.(busy || listBusy); }, [busy, listBusy, onBusyChange]);
    const [failure, setFailure] = useState(undefined);
    const disabled = props.readOnly || save.disabled;
    const profileDisabled = disabled;
    const routeInvalid = route.length > 0 && !ROUTE_PATTERN.test(route);
    const routeTaken = taken.includes(route);
    const normalizedBaseURL = baseURL.trim();
    const baseUrlInvalid = baseURL.length > 0 && !isHttpUrl(normalizedBaseURL);
    // Rows are checked by the same per-row validator the editor cards use, so a
    // bad row is named by its position here too. Capacities have route-level
    // fallbacks; what a route cannot default is at least one model.
    const modelFailure = validateDeepSeekModels(models);
    const keyFailure = apiKeyFailure(keyDraft);
    // The typed key with paste whitespace removed. A blank field yields an empty
    // string, which the create path reads as a parameter-only save.
    const keyValue = keyDraft.trim();
    const ready = route.length > 0 && !routeInvalid && !routeTaken
        && normalizedBaseURL.length > 0 && !baseUrlInvalid && models.length > 0 && modelFailure === undefined
        && keyFailure === undefined;
    // The one blocked gate worth a line under the form. A satisfied card says
    // nothing at all rather than printing an empty paragraph.
    const hint = failure !== undefined || ready
        // The key field prints its own failure directly beneath itself, so a card
        // blocked only by the key stays silent here rather than answering with the
        // next unmet gate — which is satisfied, and reads as a second, false fault.
        || keyFailure !== undefined
        // Same for the route id, and it must be tested rather than assumed: the
        // fallback arm below reads "no models yet", so an unmet route gate would
        // fall through to it and contradict the filled-in list right above.
        || route.length === 0 || routeInvalid || routeTaken || baseUrlInvalid
        ? undefined
        : normalizedBaseURL.length === 0
            ? t('customNeedsBaseUrl')
            : modelFailure !== undefined
                ? `${t('model')} ${String(modelFailure.index + 1)}: ${t(modelFailure.key)}`
                : t('customNeedsModels');
    const create = async () => {
        if (disabled)
            return;
        setFailure(undefined);
        const profile = { ...displayName.length === 0 ? {} : { displayName }, api: protocol, baseURL: normalizedBaseURL, models: models.map(model => ({ ...model })) };
        const submittedVersion = keyDraftVersion.current;
        await save.start({ ns: NS, settingsPath: ['providers', route], ops: [{ op: 'set', path: ['providers', route], value: profile }], expectedRevision: openedAt, rotateCredential: keyValue.length > 0 }, { route, displayName, baseURL, protocol, models }, keyValue, () => {
            if (keyDraftVersion.current === submittedVersion)
                changeKeyDraft('');
        });
    };
    return (_jsxs("div", { className: styles['editor'], children: [_jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('customRoute') }), _jsx("input", { className: styles['input'], type: "text", value: route, placeholder: "acme-gateway", "aria-label": t('customRoute'), disabled: profileDisabled, onChange: (event) => { setRoute(event.target.value); } })] }), routeInvalid || routeTaken
                ? _jsx("p", { className: styles['error'], children: t(routeInvalid ? 'customRouteInvalid' : 'customRouteTaken') })
                : _jsx("p", { className: styles['advancedHint'], children: t('customRouteHint') }), _jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('customDisplayName') }), _jsx("input", { className: styles['input'], type: "text", value: displayName, placeholder: route.length === 0 ? t('customDisplayName') : route, "aria-label": t('customDisplayName'), disabled: profileDisabled, onChange: (event) => { setDisplayName(event.target.value); } })] }), _jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('baseUrl') }), _jsx("input", { className: styles['input'], type: "text", value: baseURL, placeholder: t(protocol === 'anthropic-messages'
                            ? 'customAnthropicBaseUrlPlaceholder'
                            : 'customBaseUrlPlaceholder'), "aria-label": t('baseUrl'), "aria-invalid": baseUrlInvalid, disabled: profileDisabled, onChange: (event) => { setBaseURL(event.target.value); } })] }), baseUrlInvalid ? _jsx("p", { className: styles['error'], children: t('customBaseUrlInvalid') }) : null, _jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('customApi') }), _jsx("select", { className: `${styles['input']} ${styles['selectInput']}`, value: protocol, "aria-label": t('customApi'), disabled: profileDisabled, onChange: (event) => { setProtocol(event.target.value); }, children: protocols.map(choice => _jsx("option", { value: choice, children: protocolLabel(t, choice) }, choice)) })] }), _jsxs("div", { className: styles['field'], children: [_jsx("span", { className: styles['fieldLabel'], children: t('keyInput') }), _jsx("input", { className: styles['input'], type: "password", autoComplete: "new-password", value: keyDraft, placeholder: t('keyPlaceholder'), "aria-label": t('keyInput'), disabled: disabled, onChange: (event) => { changeKeyDraft(event.target.value); } }), keyFailure === undefined
                        ? null
                        : _jsx("p", { className: styles['error'], children: t(keyFailure === 'keyBlank' ? 'keyBlankNew' : keyFailure) })] }), _jsx(ModelListEditor, { models: models, onChange: setModels, probe: {
                    settingsNs: NS,
                    baseURL: normalizedBaseURL,
                    api: protocol,
                    ...keyValue.length === 0 ? {} : { apiKey: keyValue },
                }, probeBlocked: baseUrlInvalid
                    ? 'customBaseUrlInvalid'
                    : keyFailure === 'keyBlank' ? 'keyBlankNew' : keyFailure, operations: operations, t: t, disabled: profileDisabled, onBusyChange: setListBusy }), _jsx("p", { className: styles['advancedHint'], children: t('saveNoVerification') }), save.controls, failure !== undefined ? _jsx("p", { className: styles['error'], children: failure }) : null, hint === undefined ? null : _jsx("p", { className: styles['advancedHint'], children: hint }), _jsx(EditorFooter, { t: t, busy: busy, submitDisabled: disabled || !ready, submitLabelKey: "create", submitBusyLabelKey: "creating", onCancel: () => { changeKeyDraft(''); save.cancel(); props.onClose(save.record?.phase === 'complete'); }, onSubmit: () => { void create(); } })] }));
}
//# sourceMappingURL=CustomProviderCard.js.map