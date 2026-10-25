import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from "react/jsx-runtime";
/** Plan and storyboard controls share the granted video-settings draft and conversation. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import { ChoiceField, NumberField } from "./Fields.js";
import css from './VideoSettings.module.css';
import { videoErrorText, mediaUploadErrorMessage } from "./video-error-messages.js";
export function isGenerationConcurrencyView(value, ownerEpoch) {
    if (value === null || typeof value !== 'object')
        return false;
    const view = value;
    return view.ownerEpoch === ownerEpoch && typeof view.revision === 'string' && /^[a-f0-9]{64}$/.test(view.revision)
        && typeof view.maxConcurrent === 'number' && Number.isSafeInteger(view.maxConcurrent) && view.maxConcurrent >= 1
        && view.verifiedProviderLimit === null && view.effectiveMaxConcurrent === view.maxConcurrent;
}
export function generationConcurrencyInput(value) {
    const input = value.trim(), amount = Number(input);
    return /^[1-9][0-9]*$/.test(input) && Number.isSafeInteger(amount) ? amount : null;
}
const videoModels = {
    'doubao-seedance-2-0-260128': 'Seedance 2.0',
    'doubao-seedance-2-5-260628': 'Seedance 2.5',
};
const providerKey = (value) => JSON.stringify([value.configId, value.revision, value.model, value.endpointId ?? null]);
/** Fixed documented model support, available only for the actual configured selection. */
export function generationPlanOptions(plan, inspection) {
    const selected = plan.provider;
    const configured = selected && inspection?.providerOptions.some(item => item.configured && providerKey(item) === providerKey(selected));
    const model = configured ? selected.model : undefined;
    const omni = model === 'doubao-seedance-2-5-260628';
    return {
        formats: omni ? ['mp4', 'mov'] : model === 'doubao-seedance-2-0-260128' ? ['mp4'] : [],
        taskTypes: omni ? ['auto', 'reference', 'edit', 'extend'] : [],
        omni,
    };
}
const referenceRoles = { image: ['first_frame', 'last_frame', 'reference_image'], video: ['reference_video'], audio: ['reference_audio'] };
export function generationPresentationValues(value) {
    return { modelSubtitles: value?.modelSubtitles ?? false, titleCards: value?.titleCards ?? false,
        localSubtitles: value?.localSubtitles ?? !(value?.modelSubtitles ?? false), localCover: value?.localCover ?? true };
}
/** Explicit choices only: rendering defaults must not materialize them into saved preferences. */
export function GenerationPresentationPreferences({ value, disabled, onChange, t }) {
    const active = useRef(true);
    const latest = useRef({ disabled, onChange });
    latest.current = { disabled, onChange };
    useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
    const current = generationPresentationValues(value);
    const labels = { modelSubtitles: 'modelSubtitles', titleCards: 'titleCards',
        localSubtitles: 'localSubtitles', localCover: 'localCover' };
    return _jsxs("fieldset", { disabled: disabled, children: [_jsx("legend", { children: t('generationPresentation') }), Object.keys(labels).map(key => _jsx(Checkbox, { label: t(labels[key]), checked: current[key], disabled: disabled, onChange: (checked) => {
                    if (active.current && !latest.current.disabled)
                        latest.current.onChange({ [key]: checked });
                } }, key)), _jsx("p", { children: t('generationPresentationHint') }), _jsx(Button, { type: "button", disabled: disabled || !value || Object.keys(value).length === 0, onClick: () => {
                    if (active.current && !latest.current.disabled && value && Object.keys(value).length)
                        latest.current.onChange({});
                }, children: t('clearGenerationPresentation') })] });
}
/** Keep saved plans intact; only an unselected plan may inherit the current default.
 * @param options - Current Host-inspected provider choices.
 * @param selected - Provider already saved in the plan, including unavailable selections.
 * @param defaultProvider - Current member default from the public provider catalog.
 * @returns Initial choice for an empty plan and the supported models for one configuration.
 */
export function generationModelChoices(options, selected, defaultProvider) {
    const initial = defaultProvider && options.find(option => option.configured
        && providerKey(option) === providerKey(defaultProvider));
    const current = selected && options.find(option => option.configured && providerKey(option) === providerKey(selected));
    const profile = current || initial;
    return {
        initial: selected ? undefined : initial,
        options: options.filter(option => profile && option.configId === profile.configId && option.revision === profile.revision
            && (option.endpointId ?? null) === (profile.endpointId ?? null)),
    };
}
/** Preserve an unavailable saved value; selecting a different specification is explicit. */
export function generationSpecChoices(values, selected, unavailable) {
    if (values === undefined)
        return selected ? [{ value: selected, label: selected, disabled: true }] : [];
    const supported = [...new Set(values)];
    return [
        ...(selected && !supported.includes(selected) ? [{ value: selected, label: selected + ' · ' + unavailable, disabled: true }] : []),
        ...supported.map(value => ({ value, label: value })),
    ];
}
/** Only the public readiness enum is displayable; arbitrary Host text is not UI copy. */
export function generationReadinessReason(value) {
    const labels = {
        PROVIDER_REQUIRED: 'readinessProviderRequired', ROLE_REQUIRED: 'readinessRoleRequired', DIALOGUE_REQUIRED: 'readinessDialogueRequired',
        CREDENTIAL_NOT_CONFIGURED: 'readinessCredentialMissing', PROVIDER_SELECTION_CHANGED: 'readinessProviderChanged',
        PROVIDER_BINDING_UNAVAILABLE: 'readinessProviderUnavailable', MODEL_UNSUPPORTED: 'readinessModelUnsupported',
        VIDEO_SPEC_UNSUPPORTED: 'readinessSpecUnsupported', DURATION_UNSUPPORTED: 'readinessDurationUnsupported',
        ROLE_COMBINATION_UNSUPPORTED: 'readinessRolesUnsupported', GENERATION_SHOTS_UNSUPPORTED: 'storyboardUnsupported',
        GENERATION_REFERENCES_UNSUPPORTED: 'readinessReferencesUnsupported', SHOT_ROLE_UNAVAILABLE: 'readinessShotRoleUnavailable',
        SHOT_VOICE_UNSUPPORTED: 'readinessVoiceUnsupported', SHOT_REFERENCE_UNAVAILABLE: 'readinessReferenceUnavailable',
        SHOT_DURATION_REQUIRED: 'readinessShotDurationRequired', STORYBOARD_EXCEEDS_DURATION: 'readinessStoryboardTooLong',
        NO_TRUSTED_SUCCESS_EVIDENCE: 'readinessProviderUnverified', LEGACY_CREDENTIAL_VERSION_UNPROVABLE: 'readinessProviderUnverified',
    };
    return typeof value === 'string' && Object.hasOwn(labels, value)
        ? labels[value] : 'readinessDetailsUnavailable';
}
export function generationReadinessRows(value) {
    return ['filled', 'local', 'verified'].map(key => {
        const check = value?.[key];
        const allowed = key === 'filled' ? ['complete', 'incomplete'] : key === 'local' ? ['ready', 'blocked'] : ['verified', 'unverified'];
        return { key, state: check && allowed.includes(check.state) ? check.state : 'planUnchecked',
            reasons: [...new Set((Array.isArray(check?.reasons) ? check.reasons : []).map(generationReadinessReason))] };
    });
}
/** Display projection of the fixed optional read field; it never grants access or generation. */
export function generationEnvironmentView(value) {
    const record = (input) => input !== null && typeof input === 'object' && !Array.isArray(input);
    const reasons = [
        ['PROVIDER_REQUIRED', 'readinessProviderRequired'], ['PROVIDER_SERVICE_UNAVAILABLE', 'environmentProviderUnavailable'],
        ['PROVIDER_BINDING_UNAVAILABLE', 'readinessProviderUnavailable'], ['CREDENTIAL_NOT_CONFIGURED', 'readinessCredentialMissing'],
        ['CREDENTIAL_PRESENCE_UNKNOWN', 'environmentCredentialUnknown'], ['ROLE_REQUIRED', 'environmentRoleRequired'],
        ['ROLE_ASSETS_INCOMPLETE', 'environmentRoleIncomplete'], ['ROLE_SERVICE_UNAVAILABLE', 'environmentRoleUnavailable'],
        ['GENERATION_POLICY_UNAVAILABLE', 'environmentPolicyUnavailable'], ['GENERATION_CATALOG_UNAVAILABLE', 'environmentCatalogUnavailable'],
        ['CATALOG_EXPIRED', 'environmentCatalogExpired'], ['CATALOG_SIGNATURE_INVALID', 'environmentCatalogUntrusted'],
        ['CATALOG_ROLLBACK', 'environmentCatalogUntrusted'], ['MACHINE_POLICY_DIGEST_MISMATCH', 'environmentPolicyUnavailable'],
        ['DOC_SOURCE_DRIFT', 'environmentCatalogUntrusted'], ['SNAPSHOT_CLOCK_SKEW', 'environmentClockSkew'],
        ['GENERATION_PROFILE_UNTRUSTED', 'environmentPolicyUnavailable'], ['FFMPEG_UNAVAILABLE', 'environmentFFmpegUnavailable'],
    ];
    const keys = ['provider', 'credential', 'roles', 'ffmpeg'];
    const valid = record(value) && value.schemaVersion === 1 && (value.localState === 'ready' || value.localState === 'blocked')
        && value.providerVerification === 'NOT_RUN';
    const rows = keys.map(key => {
        const check = valid ? value[key] : undefined;
        const reason = record(check) ? reasons.find(([code]) => code === check.code)?.[1] : undefined;
        const validCheck = record(check) && (check.state === 'ready' || check.state === 'blocked' || check.state === 'unknown')
            && (check.code === null || reason !== undefined) && !(check.state === 'ready' && check.code !== null);
        const counts = key === 'roles' && record(check) && typeof check.readyCount === 'number' && typeof check.totalCount === 'number'
            && Number.isSafeInteger(check.readyCount) && Number.isSafeInteger(check.totalCount)
            && check.readyCount >= 0 && check.totalCount >= check.readyCount
            ? { ready: check.readyCount, total: check.totalCount } : undefined;
        const state = validCheck && (key !== 'roles' || counts !== undefined)
            ? check.state === 'ready' ? 'ready' : check.state === 'blocked' ? 'blocked' : 'unknown' : 'unknown';
        return { key, state, reason: validCheck ? reason : undefined, counts: validCheck ? counts : undefined };
    });
    // Unselected roles are advisory; the Host reports general local readiness.
    const requiredRows = rows.filter(row => row.key !== 'roles');
    const localState = !valid || requiredRows.some(row => row.state === 'unknown') ? 'unknown'
        : requiredRows.some(row => row.state === 'blocked') ? 'blocked' : value.localState;
    return { localState: localState === 'ready' ? 'ready' : localState === 'blocked' ? 'blocked' : 'unknown',
        providerVerification: valid ? 'NOT_RUN' : 'UNKNOWN', rows };
}
export function GenerationEnvironmentReadiness({ ownerEpoch, read, enabled, openSection, t }) {
    const [loaded, setLoaded] = useState();
    const [loading, setLoading] = useState(false);
    const control = useRef(), active = useRef(true);
    const latest = useRef({ ownerEpoch, read, enabled });
    latest.current = { ownerEpoch, read, enabled };
    const current = () => active.current && latest.current.enabled && latest.current.ownerEpoch === ownerEpoch && latest.current.read === read;
    const reload = async () => {
        if (!read || !ownerEpoch || !enabled || !current() || control.current)
            return;
        const operation = new AbortController();
        control.current = operation;
        setLoaded(undefined);
        setLoading(true);
        try {
            const value = await read(operation.signal);
            operation.signal.throwIfAborted();
            if (current() && control.current === operation)
                setLoaded({ ownerEpoch, value });
        }
        catch {
            if (current() && control.current === operation && !operation.signal.aborted)
                setLoaded(undefined);
        }
        finally {
            if (control.current === operation) {
                control.current = undefined;
                if (active.current)
                    setLoading(false);
            }
        }
    };
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; control.current?.abort(); control.current = undefined; };
    }, []);
    useEffect(() => {
        setLoaded(undefined);
        setLoading(false);
        if (enabled)
            void reload();
        return () => { control.current?.abort(); control.current = undefined; };
    }, [ownerEpoch, read, enabled]);
    const view = enabled && loaded !== undefined && loaded.ownerEpoch === ownerEpoch ? loaded.value : generationEnvironmentView(undefined);
    const labels = { provider: 'environmentProvider', credential: 'environmentCredential', roles: 'environmentRoles',
        policy: 'environmentPolicy', catalog: 'environmentCatalog', ffmpeg: 'environmentFFmpeg' };
    const states = { ready: 'environmentReady', blocked: 'environmentBlocked', unknown: 'environmentUnavailable' };
    return _jsxs("section", { className: css.card, "aria-label": t('generationEnvironment'), "aria-busy": loading, children: [_jsx("h4", { children: t('generationEnvironment') }), _jsx("p", { role: "status", "aria-live": "polite", children: t(states[view.localState]) }), _jsx("dl", { children: view.rows.map(row => _jsxs("div", { children: [_jsx("dt", { children: t(labels[row.key]) }), _jsxs("dd", { children: [t(states[row.state]), row.counts && _jsxs("p", { children: [t('environmentRoleCounts'), ": ", row.counts.ready, " / ", row.counts.total] }), row.reason && _jsx("p", { children: t(row.reason) }), row.state !== 'ready' && (row.key === 'provider' || row.key === 'credential') &&
                                    _jsx(Button, { variant: "ghost", disabled: !enabled, onClick: () => openSection('models'), children: t('openModels') }), row.state !== 'ready' && row.key === 'roles' &&
                                    _jsx(Button, { variant: "ghost", disabled: !enabled, onClick: () => openSection('characters'), children: t('environmentOpenRoles') })] })] }, row.key)) }), _jsx("p", { children: t(view.providerVerification === 'NOT_RUN' ? 'environmentProviderNotRun' : 'environmentVerificationUnknown') }), _jsx("p", { children: t('environmentScope') }), _jsx(Button, { variant: "ghost", disabled: !enabled || !ownerEpoch || !read || loading, onClick: () => { void reload(); }, children: t('environmentReadAgain') })] });
}
function Dialogue({ value, label, disabled, commit }) {
    const [text, setText] = useState(value);
    const focused = useRef(false);
    useEffect(() => { if (!focused.current)
        setText(value); }, [value]);
    return _jsxs("label", { children: [label, _jsx("textarea", { value: text, disabled: disabled, onFocus: () => { focused.current = true; }, onChange: event => { setText(event.currentTarget.value); }, onBlur: () => { focused.current = false; if (text !== value)
                    commit(text); } })] });
}
/** A saved preference and the effective account capacity are separate facts. */
export function GenerationConcurrencyPreferences({ view, ownerEpoch, read, save, enabled = true, t }) {
    const [loaded, setLoaded] = useState(view);
    const current = ownerEpoch && isGenerationConcurrencyView(loaded, ownerEpoch) ? loaded : undefined;
    const [amount, setAmount] = useState(current ? String(current.maxConcurrent) : '');
    const [busy, setBusy] = useState(false), [message, setMessage] = useState();
    const pending = useRef();
    const active = useRef(true);
    const latest = useRef({ ownerEpoch, read, save, enabled });
    latest.current = { ownerEpoch, read, save, enabled };
    const fingerprint = JSON.stringify(current), latestView = useRef(fingerprint);
    latestView.current = fingerprint;
    const validContext = () => active.current && latest.current.enabled && latest.current.ownerEpoch === ownerEpoch
        && latest.current.read === read && latest.current.save === save;
    const clear = () => { latestView.current = undefined; setLoaded(undefined); setAmount(''); };
    const accept = (value) => {
        if (!ownerEpoch || !isGenerationConcurrencyView(value, ownerEpoch))
            throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED');
        latestView.current = JSON.stringify(value);
        setLoaded(value);
        setAmount(String(value.maxConcurrent));
    };
    const reload = async () => {
        if (!enabled || !read || !ownerEpoch || !validContext() || pending.current?.kind === 'save')
            return;
        pending.current?.control.abort();
        const operation = { kind: 'read', control: new AbortController() };
        pending.current = operation;
        clear();
        setBusy(true);
        setMessage(undefined);
        try {
            const value = await read(operation.control.signal);
            operation.control.signal.throwIfAborted();
            if (pending.current !== operation || !validContext())
                return;
            accept(value);
        }
        catch {
            if (!operation.control.signal.aborted && validContext())
                setMessage(t('generationConcurrencyReadFailed'));
        }
        finally {
            if (pending.current === operation) {
                pending.current = undefined;
                if (active.current)
                    setBusy(false);
            }
        }
    };
    useEffect(() => {
        active.current = true;
        return () => { active.current = false; pending.current?.control.abort(); pending.current = undefined; };
    }, []);
    useEffect(() => {
        setBusy(false);
        setMessage(undefined);
        if (enabled && read)
            void reload();
        else if (!enabled || !current)
            clear();
        return () => { pending.current?.control.abort(); pending.current = undefined; };
    }, [ownerEpoch, read, save, enabled]);
    const available = enabled && current !== undefined && typeof save === 'function';
    const persist = async () => {
        if (!available || !current || !save || pending.current || !validContext()
            || latestView.current !== fingerprint || JSON.stringify(current) !== fingerprint)
            return;
        const maxConcurrent = generationConcurrencyInput(amount);
        if (maxConcurrent === null) {
            setMessage(t('generationConcurrencyInvalid'));
            return;
        }
        const operation = { kind: 'save', control: new AbortController() };
        pending.current = operation;
        setBusy(true);
        setMessage(undefined);
        try {
            const result = await save({ ownerEpoch: current.ownerEpoch, expectedRevision: current.revision, maxConcurrent,
                signal: operation.control.signal });
            operation.control.signal.throwIfAborted();
            if (!validContext() || pending.current !== operation || latestView.current !== fingerprint)
                return;
            if (!isGenerationConcurrencyView(result, current.ownerEpoch) || result.maxConcurrent !== maxConcurrent)
                throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED');
            accept(result);
            setMessage(t('generationConcurrencySaved'));
        }
        catch (error) {
            if (!operation.control.signal.aborted && validContext() && pending.current === operation) {
                clear();
                const changed = error instanceof Error && ['GENERATION_CONCURRENCY_CONFLICT', 'MEMBER_CHANGED'].includes(error.message);
                if (changed && read) {
                    try {
                        const value = await read(operation.control.signal);
                        operation.control.signal.throwIfAborted();
                        if (!validContext() || pending.current !== operation)
                            return;
                        accept(value);
                        setMessage(t(error.message === 'MEMBER_CHANGED' ? 'generationConcurrencyChanged' : 'generationConcurrencyConflict'));
                    }
                    catch {
                        if (!operation.control.signal.aborted && validContext())
                            setMessage(t('generationConcurrencyReadFailed'));
                    }
                }
                else
                    setMessage(t('generationConcurrencySaveFailed'));
            }
        }
        finally {
            if (pending.current === operation) {
                pending.current = undefined;
                if (active.current)
                    setBusy(false);
            }
        }
    };
    return _jsxs("div", { children: [_jsxs("fieldset", { disabled: busy || !available, "aria-busy": busy, children: [_jsx("legend", { children: t('generationConcurrency') }), _jsxs("label", { children: [t('configuredConcurrency'), _jsx("input", { inputMode: "numeric", value: amount, onChange: event => setAmount(event.currentTarget.value) })] }), _jsxs("p", { children: [t('effectiveConcurrency'), ": ", current?.effectiveMaxConcurrent ?? 'UNKNOWN'] }), current && _jsx("p", { children: t('providerLimitUnknown') }), !available && _jsx("p", { role: "status", children: t('generationConcurrencyUnavailable') }), _jsx(Button, { type: "button", onClick: () => { void persist(); }, children: t('saveGenerationConcurrency') })] }), read && _jsx(Button, { type: "button", disabled: !enabled || busy, onClick: () => { void reload(); }, children: t('reloadGenerationConcurrency') }), message && _jsx("p", { role: "status", children: message })] });
}
export function GenerationPlanLocation(props) {
    const state = props.useVideoSettings(value => value);
    useEffect(() => {
        if (!props.active)
            return;
        void props.activate();
        return props.deactivate;
    }, [props.active, props.activate, props.deactivate]);
    return _jsxs("section", { className: css.card, children: [_jsx("p", { children: props.t('generationPlanOnCard') }), _jsx(GenerationEnvironmentReadiness, { ownerEpoch: state.identity?.ownerEpoch, read: props.readGenerationReadiness, enabled: props.active, openSection: props.openSection, t: props.t }), _jsx(GenerationConcurrencyPreferences, { ownerEpoch: state.identity?.ownerKey, read: props.readGenerationConcurrency, save: props.saveGenerationConcurrency, enabled: props.active, t: props.t })] });
}
/** A keyed occurrence owns its request, expiry and media element. */
function RoleImage({ role, catalog, load, missing }) {
    const [src, setSrc] = useState(role?.imageUrl);
    const image = useRef(null);
    const [customFailed, setCustomFailed] = useState(false);
    useLayoutEffect(() => {
        if (role?.imageUrl && !customFailed)
            return () => { image.current?.removeAttribute('src'); };
        if (!catalog || !role?.imagePreview)
            return;
        const control = new AbortController();
        let expiry;
        const clear = () => { image.current?.removeAttribute('src'); setSrc(undefined); };
        const timeout = setTimeout(() => { control.abort(); clear(); }, 15000);
        void load(catalog, role.id, 'image', control.signal).then(result => {
            if (control.signal.aborted || result.signal.aborted || (result.expiresAt !== null && result.expiresAt <= Date.now()))
                return;
            setSrc(result.url);
            result.signal.addEventListener('abort', clear, { once: true, signal: control.signal });
            if (result.expiresAt !== null)
                expiry = setTimeout(clear, Math.max(0, Math.min(2147483647, result.expiresAt - Date.now())));
        }).catch(() => { if (!control.signal.aborted)
            clear(); }).finally(() => { clearTimeout(timeout); });
        return () => { control.abort(); clearTimeout(timeout); clearTimeout(expiry); image.current?.removeAttribute('src'); };
    }, [role, catalog, load, customFailed]);
    return src ? _jsx("img", { ref: image, className: css.roleImage, src: src, alt: role?.name, loading: "lazy", referrerPolicy: "no-referrer", onError: () => { setSrc(undefined); setCustomFailed(true); } })
        : _jsx("span", { className: css.imageMissing, children: missing });
}
function RoleVoice({ role, catalog, load, t, onStart }) {
    const audio = useRef(null);
    const request = useRef();
    const [status, setStatus] = useState('idle');
    const stop = () => {
        const previous = request.current;
        request.current = undefined;
        previous?.abort();
        if (audio.current) {
            audio.current.pause();
            audio.current.removeAttribute('src');
            audio.current.load();
        }
    };
    useLayoutEffect(() => stop, []);
    const play = async () => {
        const wasPlaying = status === 'playing' || status === 'loading';
        stop();
        setStatus('idle');
        if (wasPlaying)
            return;
        const control = new AbortController();
        request.current = control;
        setStatus('loading');
        const timeout = setTimeout(() => { if (request.current === control) {
            stop();
            setStatus('failed');
        } }, 15000);
        let expiry;
        control.signal.addEventListener('abort', () => {
            clearTimeout(timeout);
            clearTimeout(expiry);
            if (request.current === control) {
                stop();
                setStatus('idle');
            }
        }, { once: true });
        onStart(control);
        try {
            const result = await load(catalog, role.id, 'audio', control.signal);
            if (control.signal.aborted || result.signal.aborted || !audio.current)
                return;
            const expire = () => { if (request.current === control) {
                stop();
                setStatus('unavailable');
            } };
            result.signal.addEventListener('abort', expire, { once: true, signal: control.signal });
            if (result.expiresAt !== null) {
                if (result.expiresAt <= Date.now()) {
                    expire();
                    return;
                }
                expiry = setTimeout(expire, Math.min(2147483647, result.expiresAt - Date.now()));
            }
            audio.current.src = result.url;
            await audio.current.play();
            if (!control.signal.aborted)
                setStatus('playing');
        }
        catch (error) {
            if (!control.signal.aborted) {
                stop();
                setStatus(error instanceof Error && error.message === 'PREVIEW_UNAVAILABLE' ? 'unavailable' : 'failed');
            }
        }
        finally {
            clearTimeout(timeout);
        }
    };
    return _jsxs("div", { children: [_jsx(Button, { variant: "ghost", disabled: !role.audioPreview, onClick: () => { void play(); }, children: t(status === 'playing' || status === 'loading' ? 'stopRoleVoice' : 'listenRoleVoice') }), (!role.audioPreview || status === 'unavailable' || status === 'failed') &&
                _jsx("p", { role: "status", children: t(status === 'failed' ? 'roleVoiceFailed' : 'roleVoiceUnavailable') }), _jsx("audio", { ref: audio, preload: "none", onEnded: () => { stop(); setStatus('idle'); }, onError: () => { stop(); setStatus('failed'); }, onPlay: event => { event.currentTarget.closest('aside')?.querySelectorAll('audio').forEach(item => { if (item !== event.currentTarget)
                    item.pause(); }); }, onPause: () => { if (request.current && !request.current.signal.aborted) {
                    stop();
                    setStatus('idle');
                } } })] });
}
/** Explicit plan inspection produces an illustration, never a generation submission. */
export function GenerationSettings(props) {
    const { t, view, useVideoSettings } = props;
    const state = useVideoSettings(value => value);
    const roleMediaRevision = props.useRoleMediaRevision(value => value);
    const [loadedRoles, setRoles] = useState();
    const [roleError, setRoleError] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [uploadError, setUploadError] = useState();
    const [reset, setReset] = useState(0);
    const input = useRef(null);
    const operation = useRef();
    const roleAudition = useRef();
    const draft = state.draft?.target.kind === 'generation' ? state.draft : undefined;
    const plan = draft !== undefined && 'shots' in draft.style ? draft.style : undefined;
    const inspection = state.inspectionVersion === draft?.version ? state.planInspection : undefined;
    const busy = state.busy || uploading;
    const roleKey = JSON.stringify([state.identity?.ownerEpoch, roleMediaRevision, props.active, view, draft?.draftId, plan?.roles]);
    const roles = loadedRoles?.key === roleKey && props.active ? loadedRoles.value : undefined;
    const mediaKey = JSON.stringify([roleKey, roles, plan?.provider, plan?.roles]);
    useEffect(() => {
        if (!props.active)
            return;
        void props.activate(props.navigation && 'draftId' in props.navigation ? props.navigation.draftId : undefined);
        return props.deactivate;
    }, [props.active, props.activate, props.deactivate, props.navigation]);
    useEffect(() => {
        const controller = new AbortController();
        setRoles(undefined);
        setRoleError(false);
        setUploading(false);
        if (!props.active)
            return;
        void props.loadRoles(controller.signal).then(next => { if (!controller.signal.aborted)
            setRoles({ key: roleKey, value: next }); })
            .catch(() => { if (!controller.signal.aborted)
            setRoleError(true); });
        return () => { controller.abort(); operation.current?.abort(); };
    }, [roleKey, props.loadRoles]);
    useEffect(() => { if (props.active && draft !== undefined)
        void props.inspectPlan(); }, [props.active, draft?.draftId, draft?.version, props.inspectPlan]);
    useEffect(() => () => { void props.closeAI(); }, [props.closeAI]);
    useEffect(() => { operation.current?.abort(); setUploading(false); }, [state.identity?.ownerEpoch]);
    const models = generationModelChoices(inspection?.providerOptions ?? [], plan?.provider ?? null, roles?.defaultProvider);
    const planOptions = plan ? generationPlanOptions(plan, inspection) : undefined;
    const initialModelKey = models.initial ? providerKey(models.initial) : null;
    const initializedModel = useRef();
    useEffect(() => {
        const initial = models.initial;
        if (!props.active || busy || !initial || !draft)
            return;
        const attempt = JSON.stringify([state.identity?.ownerEpoch, draft.draftId, initialModelKey]);
        if (initializedModel.current === attempt)
            return;
        initializedModel.current = attempt;
        void props.updatePlan(current => current !== plan || current.provider ? {} : { provider: {
                configId: initial.configId, revision: initial.revision, model: initial.model,
                ...(initial.endpointId === undefined ? {} : { endpointId: initial.endpointId }),
            } });
    }, [props.active, busy, state.identity?.ownerEpoch, draft?.draftId, initialModelKey, props.updatePlan]);
    const patch = (value) => { void props.patch(value); };
    const validInput = (event) => {
        const invalid = event.currentTarget.closest('section')?.querySelector('input:invalid');
        if (invalid) {
            invalid.reportValidity();
            return false;
        }
        return true;
    };
    const replaceShot = (shot, change) => {
        void props.updatePlan(current => ({ shots: current.shots.map(item => item.id === shot.id ? { ...item, ...change } : item) }));
    };
    const pick = async (file) => {
        operation.current?.abort();
        const controller = new AbortController();
        operation.current = controller;
        setUploading(true);
        setUploadError(undefined);
        try {
            await props.uploadReference(file, controller.signal);
        }
        catch (reason) {
            if (!controller.signal.aborted) {
                const failure = reason;
                setUploadError(mediaUploadErrorMessage(failure?.videoSettingsError?.code ?? (reason instanceof Error ? reason.message : undefined), failure?.videoSettingsError?.details));
            }
        }
        finally {
            if (operation.current === controller) {
                operation.current = undefined;
                setUploading(false);
            }
        }
    };
    return _jsx("section", { className: css.section, "aria-busy": busy, children: _jsxs("div", { className: css.mainPanel, children: [_jsx("header", { className: css.header, children: _jsx("h3", { children: t(view === 'plan' ? 'generationPlan' : 'storyboard') }) }), _jsx(GenerationEnvironmentReadiness, { ownerEpoch: state.identity?.ownerEpoch, read: props.readGenerationReadiness, enabled: props.active, openSection: props.openSection, t: t }, state.identity?.ownerEpoch), state.error !== undefined && _jsxs("p", { role: "alert", className: css.error, children: [videoErrorText(state.error), _jsx(Button, { variant: "ghost", onClick: () => { void props.refresh(); }, children: t('refresh') })] }), (roleError || uploadError) && _jsx("p", { role: "alert", className: css.error, children: uploadError ?? t('rolesUnavailable') }), plan === undefined || draft === undefined ? _jsx("p", { role: "status", children: t('working') }) : _jsxs("div", { children: [_jsxs("div", { className: css.generationWorkspace, children: [view === 'plan' ? _jsxs("div", { className: css.card, children: [_jsx(ChoiceField, { label: t('videoModel'), value: plan.provider ? providerKey(plan.provider) : '', disabled: busy || !inspection, options: [{ value: '', label: t('chooseModel'), disabled: true },
                                                ...(plan.provider && !models.options.some(option => providerKey(option) === providerKey(plan.provider))
                                                    ? [{ value: providerKey(plan.provider), label: Object.hasOwn(videoModels, plan.provider.model) ? videoModels[plan.provider.model] : plan.provider.model, disabled: true }] : []),
                                                ...models.options.map(option => ({ value: providerKey(option), label: videoModels[option.model] ?? option.model, disabled: !option.configured }))], onChange: key => {
                                                const option = models.options.find(item => item.configured && providerKey(item) === key);
                                                if (option)
                                                    patch({ provider: { configId: option.configId, revision: option.revision, model: option.model,
                                                            ...(option.endpointId === undefined ? {} : { endpointId: option.endpointId }) } });
                                            } }), _jsx(Button, { variant: "ghost", onClick: () => props.openSection('models'), children: t('openModels') }), _jsx(GenerationConcurrencyPreferences, { enabled: props.active, ownerEpoch: state.identity?.ownerKey, read: props.readGenerationConcurrency, save: props.saveGenerationConcurrency, t: t }, state.identity?.ownerKey), _jsx(ChoiceField, { label: t('aspectRatio'), value: plan.ratio, disabled: busy || !inspection?.capabilities.ratios.length, options: generationSpecChoices(inspection?.capabilities.ratios, plan.ratio, t('savedSpecUnavailable')), onChange: ratio => { if (inspection?.capabilities.ratios.includes(ratio))
                                                patch({ ratio }); } }), _jsx(ChoiceField, { label: t('resolution'), value: plan.resolution, disabled: busy || !inspection?.capabilities.resolutions.length, options: generationSpecChoices(inspection?.capabilities.resolutions, plan.resolution, t('savedSpecUnavailable')), onChange: resolution => { if (inspection?.capabilities.resolutions.includes(resolution))
                                                patch({ resolution }); } }), _jsx(ChoiceField, { label: t('generationDuration'), value: plan.duration.mode, disabled: busy || !inspection, options: [{ value: 'fixed', label: t('fixedDuration') }, { value: 'auto', label: t('smart'), disabled: inspection?.capabilities.autoDuration !== true }], onChange: mode => patch({ duration: mode === 'auto' ? { mode } : { mode, seconds: inspection?.capabilities.minDurationSeconds ?? 5 } }) }), plan.duration.mode === 'fixed' && _jsx(NumberField, { label: t('generationDuration'), value: plan.duration.seconds, min: inspection?.capabilities.minDurationSeconds ?? 1, max: inspection?.capabilities.maxDurationSeconds ?? 600, step: "any", unit: t('seconds'), invalid: t('invalidNumber'), disabled: busy || inspection?.capabilities.minDurationSeconds == null, onChange: seconds => patch({ duration: { mode: 'fixed', seconds } }) }), _jsx(Checkbox, { label: t('generateAudio'), checked: plan.generateAudio, disabled: busy, onChange: generateAudio => patch({ generateAudio }) }), _jsx(GenerationPresentationPreferences, { value: plan.presentation, disabled: busy || !props.active, onChange: presentation => patch({ presentation }), t: t }, JSON.stringify([state.identity?.ownerEpoch, draft.draftId])), _jsx(ChoiceField, { label: t('outputFormat'), value: plan.format, disabled: busy || !props.active || !planOptions?.formats.length, options: generationSpecChoices(planOptions?.formats, plan.format, t('savedSpecUnavailable')), onChange: format => { if (planOptions?.formats.some(value => value === format) && (format === 'mp4' || format === 'mov'))
                                                patch({ format }); } }), _jsx(ChoiceField, { label: t('generationTaskType'), value: plan.taskType ?? 'auto', disabled: busy || !props.active || !planOptions?.taskTypes.length, options: generationSpecChoices(planOptions?.taskTypes, plan.taskType ?? 'auto', t('savedSpecUnavailable')).map(item => ({
                                                ...item, label: item.value === 'auto' ? t('generationTaskAuto') : item.value === 'reference' ? t('generationTaskReference')
                                                    : item.value === 'edit' ? t('generationTaskEdit') : t('generationTaskExtend'),
                                            })), onChange: taskType => {
                                                if (planOptions?.taskTypes.some(value => value === taskType)
                                                    && (taskType === 'auto' || taskType === 'reference' || taskType === 'edit' || taskType === 'extend'))
                                                    patch({ taskType });
                                            } }), ['watermark', 'returnLastFrame'].map(key => _jsx(ChoiceField, { label: t(key), value: plan[key] === undefined ? '' : String(plan[key]), disabled: busy || !props.active || !planOptions?.omni, options: [{ value: '', label: t('modelDefault'), disabled: true }, { value: 'true', label: t('generationEnabled') }, { value: 'false', label: t('generationDisabled') }], onChange: value => { if (planOptions?.omni && (value === 'true' || value === 'false'))
                                                patch({ [key]: value === 'true' }); } }, key)), _jsxs("p", { children: [t('generationCount'), ": ", plan.count] }), _jsxs("fieldset", { children: [_jsx("legend", { children: t('roles') }), roles?.roles.map(role => _jsx(Checkbox, { label: role.name, checked: plan.roles.some(item => item.roleId === role.id), disabled: busy, onChange: checked => {
                                                        void props.updatePlan(current => ({ roles: checked
                                                                ? [...current.roles.filter(item => item.roleId !== role.id), { roleId: role.id, roleRevision: roles.revision }]
                                                                : current.roles.filter(item => item.roleId !== role.id) }));
                                                    } }, role.id))] }), _jsx("h4", { children: t('references') }), _jsx("ul", { children: plan.references.map((ref) => _jsxs("li", { children: [ref.kind, _jsx(ChoiceField, { label: t('generationReferenceRole'), value: ref.role ?? '', disabled: busy || !props.active || !planOptions?.omni, options: [{ value: '', label: t('modelDefault') },
                                                            ...generationSpecChoices(referenceRoles[ref.kind], ref.role ?? '', t('savedSpecUnavailable')).filter(item => item.value !== '').map(item => ({
                                                                ...item, label: item.value === 'first_frame' ? t('referenceFirstFrame') : item.value === 'last_frame' ? t('referenceLastFrame')
                                                                    : item.value === 'reference_image' ? t('referenceImage') : item.value === 'reference_video' ? t('referenceVideo') : t('referenceAudio'),
                                                            }))], onChange: role => {
                                                            const selectedRole = referenceRoles[ref.kind].find(value => value === role);
                                                            if (!planOptions?.omni || role !== '' && selectedRole === undefined)
                                                                return;
                                                            void props.updatePlan((current) => ({ references: current.references.map(item => {
                                                                    if (item.sourceId !== ref.sourceId || item.kind !== ref.kind)
                                                                        return item;
                                                                    const { role: previousRole, ...original } = item;
                                                                    return selectedRole === undefined ? original : { ...original, role: selectedRole };
                                                                }) }));
                                                        } }), _jsx(Button, { variant: "ghost", disabled: busy, onClick: () => {
                                                            void props.updatePlan(current => ({
                                                                references: current.references.filter(item => item.sourceId !== ref.sourceId),
                                                                shots: current.shots.map(shot => ({ ...shot, referenceSourceIds: shot.referenceSourceIds.filter(id => id !== ref.sourceId) })),
                                                            }));
                                                        }, children: t('removeReference') })] }, ref.sourceId)) }), _jsx("p", { children: t('generationReferenceHint') }), _jsx("input", { ref: input, hidden: true, type: "file", accept: "image/*,video/*,audio/*", disabled: busy, onChange: event => {
                                                const file = event.currentTarget.files?.[0];
                                                event.currentTarget.value = '';
                                                if (file)
                                                    void pick(file);
                                            } }), _jsx(Button, { variant: "outline", disabled: busy, onClick: () => input.current?.click(), children: t('chooseReference') })] }) : _jsxs("div", { className: css.card, children: [plan.shots.map((shot, index) => _jsxs("fieldset", { children: [_jsxs("legend", { children: [t('shot'), " ", index + 1] }), _jsx(ChoiceField, { label: t('shotRole'), value: shot.roleId ?? '', disabled: busy, options: [{ value: '', label: t('noRole') }, ...(roles?.roles ?? []).filter(role => plan.roles.some(ref => ref.roleId === role.id)).map(role => ({ value: role.id, label: role.name }))], onChange: roleId => replaceShot(shot, { roleId: roleId || null }) }), _jsx(ChoiceField, { label: t('voice'), value: shot.voice, disabled: busy, options: ['none', 'video', 'doubao'].map(value => ({ value, label: t(value === 'none' ? 'noVoice' : value === 'video' ? 'videoVoice' : 'doubaoVoice'),
                                                        disabled: value !== 'none' && inspection?.capabilities.voices.includes(value) !== true })), onChange: voice => replaceShot(shot, { voice }) }), _jsx(Dialogue, { label: t('dialogue'), value: shot.text, disabled: busy, commit: text => replaceShot(shot, { text }) }), _jsx(Checkbox, { label: t('smartShotDuration'), checked: shot.durationSeconds === null, disabled: busy, onChange: checked => replaceShot(shot, { durationSeconds: checked ? null : 1 }) }), shot.durationSeconds !== null && _jsx(NumberField, { label: t('generationDuration'), value: shot.durationSeconds, min: 0.001, max: 600, step: "any", unit: t('seconds'), invalid: t('invalidNumber'), disabled: busy, onChange: durationSeconds => replaceShot(shot, { durationSeconds }) }), plan.references.map(ref => _jsx(Checkbox, { label: ref.kind + ' · ' + (plan.references.indexOf(ref) + 1), checked: shot.referenceSourceIds.includes(ref.sourceId), disabled: busy, onChange: checked => {
                                                        void props.updatePlan(current => ({ shots: current.shots.map(item => item.id !== shot.id ? item : { ...item,
                                                                referenceSourceIds: checked ? [...new Set([...item.referenceSourceIds, ref.sourceId])]
                                                                    : item.referenceSourceIds.filter(id => id !== ref.sourceId) }) }));
                                                    } }, ref.sourceId)), _jsx(Button, { variant: "ghost", disabled: busy || index === 0, onClick: () => {
                                                        void props.updatePlan(current => {
                                                            const shots = [...current.shots], at = shots.findIndex(item => item.id === shot.id);
                                                            if (at > 0)
                                                                [shots[at - 1], shots[at]] = [shots[at], shots[at - 1]];
                                                            return { shots };
                                                        });
                                                    }, children: t('moveUp') }), _jsx(Button, { variant: "ghost", disabled: busy, onClick: () => { void props.updatePlan(current => ({ shots: current.shots.filter(item => item.id !== shot.id) })); }, children: t('removeShot') })] }, draft.draftId + ':' + shot.id)), _jsx(Button, { variant: "outline", disabled: busy, onClick: () => {
                                                const id = crypto.randomUUID();
                                                void props.updatePlan(current => ({ shots: [...current.shots,
                                                        { id, roleId: null, voice: 'none', text: '', durationSeconds: null, referenceSourceIds: [] }] }));
                                            }, children: t('addShot') })] }), _jsxs("aside", { className: css.card, "aria-label": t('planPreview'), children: [_jsx("h4", { children: t('planPreview') }), _jsx("p", { children: t('illustrationOnly') }), _jsx("p", { children: t('storyboardUnsupported') }), inspection ? _jsxs(_Fragment, { children: [_jsx("dl", { children: generationReadinessRows(inspection.readiness).map(({ key, state, reasons }) => _jsxs("div", { children: [_jsx("dt", { children: t(key === 'filled' ? 'filledLevel' : key === 'local' ? 'localLevel' : 'verifiedLevel') }), _jsxs("dd", { children: [t(state), reasons.map(reason => _jsx("p", { children: t(reason) }, reason))] })] }, key)) }), _jsx("p", { children: t('localReadinessScope') }), _jsxs("p", { children: [inspection.preview.parameters.provider?.model ?? t('chooseModel'), " \u00B7 ", inspection.preview.parameters.ratio, " \u00B7 ", inspection.preview.parameters.resolution] }), _jsx("h4", { children: t('selectedRoles') }), inspection.preview.parameters.roles.length === 0 ? _jsx("p", { children: t('unselectedRole') }) :
                                                    _jsx("ul", { className: css.roleSummaries, children: inspection.preview.parameters.roles.map(binding => {
                                                            const role = binding.roleRevision === roles?.revision ? roles.roles.find(item => item.id === binding.roleId) : undefined;
                                                            return _jsxs("li", { children: [_jsx(RoleImage, { role: role, catalog: roles, load: props.loadRolePreview, missing: t('boundImageMissing') }), _jsxs("div", { children: [_jsx("strong", { children: role?.name ?? binding.roleId }), _jsx("p", { children: role?.description }), _jsxs("p", { children: [t('voice'), ": ", role?.voiceName ?? t('boundVoiceUnknown')] }), role && roles && _jsx(RoleVoice, { role: role, catalog: roles, load: props.loadRolePreview, t: t, onStart: control => { roleAudition.current?.abort(); roleAudition.current = control; } }), !role && _jsx("p", { children: t('roleBindingUnverified') }), _jsx(Button, { variant: "ghost", onClick: () => props.openSection('characters', { roleId: binding.roleId }), children: t('viewRole') })] })] }, binding.roleId);
                                                        }) }), _jsx("h4", { children: t('references') }), inspection.preview.parameters.references.length ? _jsx("ul", { children: inspection.preview.parameters.references.map((ref, index) => _jsxs("li", { children: [t(ref.kind === 'image' ? 'imageReference' : ref.kind === 'video' ? 'videoReference' : 'audioReference'), " ", index + 1, " \u00B7 ", t('referencePreviewMissing')] }, ref.sourceId)) }) : _jsx("p", { children: t('noReferences') }), _jsx("ol", { className: css.storyStrip, "aria-label": t('storyboard'), children: inspection.preview.shots.map((shot, index) => {
                                                        const binding = inspection.preview.parameters.roles.find(item => item.roleId === shot.roleId);
                                                        const role = binding?.roleRevision === roles?.revision ? roles?.roles.find(item => item.id === shot.roleId) : undefined;
                                                        return _jsxs("li", { children: [_jsxs("strong", { children: [t('shot'), " ", index + 1] }), _jsx(RoleImage, { role: role, catalog: roles, load: props.loadRolePreview, missing: t(shot.roleId === null ? 'unselectedRole' : 'boundImageMissing') }), _jsx("p", { children: role?.name ?? (shot.roleId === null ? t('noRole') : t('roleBindingUnverified')) }), _jsxs("p", { children: [t('voice'), ": ", t(shot.voice === 'none' ? 'noVoice' : shot.voice === 'video' ? 'videoVoice' : 'doubaoVoice')] }), _jsx("p", { children: shot.text }), _jsx("p", { children: shot.durationSeconds === null ? t('smartShotDuration') : shot.durationSeconds + ' ' + t('seconds') }), shot.referenceSourceIds.length > 0 && _jsx("p", { children: t('referencePreviewMissing') })] }, shot.id);
                                                    }) }), _jsx("h4", { children: t('impactTitle') }), _jsx("p", { children: t('impactCurrentDraft') }), ['roles', 'plans'].map(key => _jsxs("p", { children: [t(key === 'roles' ? 'impactRoles' : 'impactPlans'), " \u00B7 ", inspection.impact?.scope === 'current-draft'
                                                            && inspection.impact[key].state === 'complete' && Number.isSafeInteger(inspection.impact[key].count)
                                                            ? inspection.impact[key].count : t('impactUnknown')] }, key)), _jsxs("ul", { children: [inspection.affectedRoles.map(item => _jsxs("li", { children: [item.locator?.section === 'character' && item.locator.roleId === item.roleId
                                                                    ? _jsx(Button, { variant: "ghost", onClick: () => props.openSection('characters', { roleId: item.roleId }), children: item.name ?? item.roleId })
                                                                    : item.name ?? item.roleId, _jsx("p", { children: t(generationReadinessReason(item.reason)) })] }, 'role:' + item.roleId)), inspection.affectedPlans.map((item, index) => _jsxs("li", { children: [item.draftId !== null && item.locator?.section === 'video-generation' && item.locator.draftId === item.draftId
                                                                    ? _jsx(Button, { variant: "ghost", onClick: () => props.openSection('characters', { draftId: item.draftId }), children: item.name ?? item.draftId })
                                                                    : item.name ?? item.draftId ?? t('impactUnknown'), _jsx("p", { children: t(generationReadinessReason(item.reason)) })] }, 'plan:' + index))] }), [...new Set([...inspection.capabilities.reasons, ...inspection.preview.warnings].map(generationReadinessReason))]
                                                    .map(reason => _jsx("p", { className: css.error, children: t(reason) }, reason))] }) : _jsx("p", { children: t('planUnchecked') })] }, mediaKey)] }), _jsxs("footer", { className: css.footer, children: [_jsx(Button, { variant: "ghost", disabled: uploading, onClick: () => { setReset(value => value + 1); void props.reset(); }, children: t('resetCover') }), _jsx(Button, { variant: "outline", disabled: uploading || state.inspecting, onClick: event => { if (validInput(event))
                                        void props.inspectPlan(); }, children: t('inspectPlan') }), _jsx(Button, { disabled: uploading, onClick: event => {
                                        if (validInput(event))
                                            void props.saveDefault();
                                    }, children: t('saveDefault') })] })] }, draft.draftId + ':' + reset)] }) });
}
//# sourceMappingURL=GenerationSettings.js.map