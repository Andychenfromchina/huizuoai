import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Default video styles, preview and save actions in the native main panel. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Checkbox, Input, SegmentedControl, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import { CoverControls, SubtitleControls } from "./StyleControls.js";
import { MediaPreview } from "./MediaPreview.js";
import { CoverDraftPreview } from "./CoverDraftPreview.js";
import portraitSrc from "./portrait.js";
import { EditingControls } from "./EditingControls.js";
import { measuredBoxes, positionPatch } from "./preview-geometry.js";
import css from './VideoSettings.module.css';
import { videoErrorText } from "./video-error-messages.js";
import { SubtitleRatios } from "./SubtitleRatios.js";
/** Native main lifetime also owns all local-material buffers and leave guards. */
export function VideoSettingsPage(props) {
    const access = props.useMemberAccess(value => value);
    return access.allowed
        ? _jsx(VideoSettings, { ...props }, JSON.stringify([access.generation, access.ownerKey]))
        : _jsx("p", { role: "status", children: props.t('memberUnavailable') });
}
/** @param props - framework-bound settings data and Host actions. @returns the feature page. */
export function VideoSettings(props) {
    const { t, useVideoSettings } = props;
    const state = useVideoSettings(value => value);
    const pageStart = useRef(performance.now());
    useEffect(() => {
        if (!state.pageTraceId)
            return;
        const emit = (event, durationMs) => console.info('[HUIZUO_VIDEO_UI]', JSON.stringify({ schemaVersion: 1, correlationId: state.pageTraceId, page: 'video-settings', event, elapsedMs: performance.now() - pageStart.current, ...(durationMs === undefined ? {} : { durationMs }) }));
        emit('page-read-started');
        let observer;
        if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) {
            observer = new PerformanceObserver(list => { for (const entry of list.getEntries())
                emit('page-long-task', entry.duration); });
            observer.observe({ type: 'longtask' });
        }
        return () => { observer?.disconnect(); emit('page-read-left'); };
    }, [state.pageTraceId]);
    useLayoutEffect(() => {
        if (state.pageTraceId && state.styles)
            console.info('[HUIZUO_VIDEO_UI]', JSON.stringify({ schemaVersion: 1, correlationId: state.pageTraceId, page: 'video-settings', event: 'page-committed', elapsedMs: performance.now() - pageStart.current }));
    }, [state.pageTraceId, state.styles, state.draft]);
    const [media, setMedia] = useState();
    const [adjacentMedia, setAdjacentMedia] = useState();
    const [before, setBefore] = useState();
    const [mediaError, setMediaError] = useState(false);
    const [guides, setGuides] = useState(false);
    const [seconds, setSeconds] = useState(0);
    const [copyOpen, setCopyOpen] = useState(false);
    const [copyTargets, setCopyTargets] = useState([]);
    const [localMaterialsOpen, setLocalMaterialsOpen] = useState(false);
    const [localMaterialsVisited, setLocalMaterialsVisited] = useState(false);
    const videoPanel = useRef(null);
    const copyPanel = useRef(null);
    const taskSetupStatus = useRef({ dirty: false, busy: false, uncertain: false });
    const updateTaskSetupStatus = useCallback((status) => { taskSetupStatus.current = status; }, []);
    const leaveGuard = useRef(() => true);
    const previousPreview = useRef();
    const currentMedia = useRef();
    const draft = state.draft;
    const target = draft?.target ?? { kind: 'subtitle' };
    const ratioWorkspace = target.kind === 'subtitle' ? props.readSubtitleWorkspace?.() ?? props.subtitleWorkspace : undefined;
    // Editing preferences are settings-only, even if a restored draft has old preview data.
    const selectedPreview = target.kind === 'editing' ? undefined : draft?.preview;
    const busy = state.busy || state.writeUncertain || state.error?.code === 'WRITE_UNCERTAIN';
    const subtitleSampleId = target.kind === 'subtitle' && target.ratio !== undefined && target.ratio !== '9:16'
        ? `classic-subtitle-sample-${target.ratio.replace(':', 'x')}` : 'classic-subtitle-sample';
    const subtitleSampleReady = state.sampleAvailability?.status === 'AVAILABLE'
        && state.samples.some(sample => sample.sampleId === subtitleSampleId && sample.kind === 'video');
    const subtitleSourceMismatch = target.kind === 'subtitle' && state.source !== undefined
        && (!('sampleId' in state.source) || state.source.sampleId !== subtitleSampleId || (state.source.frameSeconds ?? 0) !== 0);
    // A selected sample does not prove that an older/restored preview used it.
    const previewSourceAccepted = target.kind !== 'editing' && state.source !== undefined && state.clip === undefined
        && !state.externalPreview && state.previewInputVersion === state.inputVersion
        && (target.kind === 'subtitle' ? !subtitleSourceMismatch
            : 'sampleId' in state.source && state.source.sampleId === 'classic-cover-sample' && (state.source.frameSeconds ?? 0) === 0);
    useEffect(() => { void props.activate(); return props.deactivate; }, [props.activate, props.deactivate]);
    useEffect(() => { if (copyOpen)
        copyPanel.current?.focus(); }, [copyOpen]);
    useEffect(() => props.registerLeaveGuard?.(() => leaveGuard.current()), [props.registerLeaveGuard, state.identity?.ownerEpoch]);
    useEffect(() => {
        if (localMaterialsOpen)
            videoPanel.current?.querySelectorAll('video, audio').forEach(element => { element.pause(); });
    }, [localMaterialsOpen]);
    useEffect(() => {
        setMedia(undefined);
        setBefore(undefined);
        setSeconds(0);
        previousPreview.current = undefined;
        currentMedia.current = undefined;
        setCopyOpen(false);
        setCopyTargets([]);
        setMediaError(false);
    }, [draft?.draftId, state.identity?.ownerEpoch]);
    useEffect(() => {
        if (!previewSourceAccepted) {
            setMedia(undefined);
            setBefore(undefined);
            previousPreview.current = undefined;
            currentMedia.current = undefined;
            return;
        }
        if (selectedPreview == null || selectedPreview.previewId === previousPreview.current)
            return;
        let current = true;
        setMediaError(false);
        const context = !state.externalPreview && state.previewInputVersion === state.inputVersion
            ? JSON.stringify([state.source ?? null, state.clip ?? null]) : undefined;
        void props.loadMedia(selectedPreview).then(next => {
            if (!current)
                return;
            const previous = currentMedia.current;
            const sameSource = context !== undefined && previous?.context === context
                && selectedPreview.sourceSha256.length > 0 && previous.sourceSha256 === selectedPreview.sourceSha256;
            setBefore(sameSource ? previous?.media : undefined);
            setMedia(next);
            currentMedia.current = { media: next, sourceSha256: selectedPreview.sourceSha256, context };
            previousPreview.current = selectedPreview.previewId;
        }).catch((_error) => { if (current)
            setMediaError(true); });
        return () => { current = false; };
    }, [selectedPreview, props.loadMedia, draft?.draftId, state.identity?.ownerEpoch, state.externalPreview, state.previewInputVersion, state.inputVersion, state.source, state.clip, previewSourceAccepted]);
    useEffect(() => {
        setAdjacentMedia(undefined);
        if (target.kind !== 'cover' || state.adjacentPreview === undefined)
            return;
        let current = true;
        void props.loadMedia(state.adjacentPreview).then(next => { if (current)
            setAdjacentMedia(next); })
            .catch((_error) => { if (current)
            setMediaError(true); });
        return () => { current = false; };
    }, [state.adjacentPreview, props.loadMedia, target.kind]);
    const labels = { beforeLabel: t('beforeLabel'), afterLabel: t('afterLabel'), title: t('preview'),
        empty: target.kind === 'subtitle' ? t(state.resourceStatus === 'unknown' ? 'resourcesNotLoaded' : state.resourceStatus === 'loading' ? 'resourcesLoading' : state.resourceStatus === 'error' ? 'resourcesError' : subtitleSampleReady ? 'subtitleSampleReady' : 'subtitleSampleUnavailable') : t('emptyPreview'), before: t('before'), after: t('after'),
        thumbnail: t('thumbnail'), original: t('original'), fit: t('fit'), guides: t('guides'),
        failed: t('mediaFailed'), chooseImage: t('chooseImage'), chooseVideo: t('chooseVideo'), chooseMedia: t('chooseMedia'), materialHint: t('materialHint') };
    const platform = target.kind === 'cover' ? state.platforms.find(item => item.id === target.platform) : undefined;
    const subtitleStyle = draft !== undefined && 'referenceCanvas' in draft.style ? draft.style : undefined;
    const coverStyle = draft !== undefined && 'canvas' in draft.style ? draft.style : undefined;
    const adjacentTarget = target.kind === 'cover' ? { ...target, orientation: target.orientation === 'vertical' ? 'horizontal' : 'vertical' } : undefined;
    const adjacentStyle = adjacentTarget === undefined ? undefined : props.readCoverStyle?.(adjacentTarget)
        ?? state.styles?.covers[adjacentTarget.platform]?.[adjacentTarget.orientation];
    const coverSampleReady = state.sampleAvailability?.status === 'AVAILABLE'
        && state.samples.some(sample => sample.sampleId === 'classic-cover-sample' && sample.kind === 'image');
    const editingStyle = draft !== undefined && 'pace' in draft.style ? draft.style : undefined;
    const hasWorkMusic = editingStyle?.audio.music.mode === 'selected';
    const errorText = videoErrorText(state.error);
    const conflictStyle = target.kind === 'subtitle' ? target.ratio === undefined || target.ratio === '9:16'
        ? state.conflict?.subtitle : state.conflict?.subtitleRatios?.[target.ratio]
        : target.kind === 'cover' ? state.conflict?.covers[target.platform]?.[target.orientation]
            : target.kind === 'editing' ? state.conflict?.editing : undefined;
    const stale = selectedPreview != null && (selectedPreview.draftVersion !== draft?.version
        || (!state.externalPreview && state.previewInputVersion !== state.inputVersion));
    const saved = draft !== undefined && !draft.dirty && !busy && state.error === undefined
        && state.savedDraft?.draftId === draft.draftId && state.savedDraft.version === draft.version;
    const syntheticPreview = selectedPreview?.warnings.includes('SYNTHETIC_PREVIEW_NOT_ASR') === true;
    const previewWarnings = [...new Set(selectedPreview?.warnings ?? [])].filter(warning => warning !== 'SYNTHETIC_PREVIEW_NOT_ASR'
        && !(syntheticPreview && warning === 'LOW_OR_MISSING_WORD_CONFIDENCE'));
    const previewStatus = state.previewing ? t('previewing') : stale ? t('previewPending') : undefined;
    const draftStatus = draft?.dirty ? t('dirty') : saved ? t('saved') : t('ratioUnchanged');
    const validInputs = () => {
        const invalid = videoPanel.current?.querySelector('input:invalid');
        if (!invalid)
            return true;
        // A folded field must be reachable when its unfinished value blocks an action.
        for (let parent = invalid.parentElement; parent; parent = parent.parentElement) {
            if (parent.tagName === 'DETAILS')
                parent.open = true;
        }
        setLocalMaterialsOpen(false);
        invalid.focus();
        invalid.reportValidity();
        return false;
    };
    leaveGuard.current = () => {
        if (busy || taskSetupStatus.current.busy || taskSetupStatus.current.uncertain || state.error?.code === 'WRITE_UNCERTAIN')
            return false;
        if (!validInputs())
            return false;
        if (taskSetupStatus.current.dirty || (props.hasUnsavedChanges?.() ?? draft?.dirty) || videoPanel.current?.querySelector('input[data-uncommitted="true"]'))
            return window.confirm(t('discardChanges'));
        return true;
    };
    return _jsx("section", { className: `${css.section} ${css.mainPage} ${target.kind === 'subtitle' ? css.subtitlePage : target.kind === 'cover' ? css.coverPage : target.kind === 'editing' ? css.editingPage : ''}`, "aria-label": t('nav'), "aria-busy": busy, children: _jsxs("div", { className: css.mainPanel, children: [_jsxs("div", { className: css.mainHeader, children: [_jsx(SegmentedControl, { id: "video-settings-module", className: css.moduleTabs, label: t('nav'), value: localMaterialsOpen ? 'localMaterials' : target.kind, disabled: busy, options: [{ value: 'subtitle', label: t('subtitles') }, { value: 'cover', label: t('covers'), disabled: state.platforms.length === 0 },
                                { value: 'editing', label: t('editing') }, { value: 'localMaterials', label: t('localMaterials') }], onChange: kind => {
                                if (kind === 'localMaterials') {
                                    setLocalMaterialsVisited(true);
                                    setLocalMaterialsOpen(true);
                                    return;
                                }
                                if (kind !== target.kind && !validInputs())
                                    return;
                                setLocalMaterialsOpen(false);
                                if (kind === target.kind)
                                    return;
                                const first = state.platforms[0];
                                if (kind === 'subtitle' || kind === 'editing')
                                    void props.select({ kind });
                                else if (first !== undefined)
                                    void props.select({ kind, platform: first.id, orientation: 'vertical' });
                            } }), props.close && _jsx(Button, { variant: "ghost", onClick: props.close, children: t('backToWorkspace') })] }), _jsx("div", { className: css.materialPanel, id: "video-settings-module-localMaterials-panel", role: "tabpanel", "aria-labelledby": "video-settings-module-localMaterials", hidden: !localMaterialsOpen, children: localMaterialsVisited && props.renderSlot('settings.video.localMaterials', {}, {
                        fallback: _jsx("p", { role: "status", className: css.muted, children: t('localMaterialsUnavailable') }),
                    }) }), _jsxs("div", { ref: videoPanel, className: css.videoPanel, hidden: localMaterialsOpen, children: [_jsxs("div", { className: css.videoScroll, children: [state.identity && props.readTaskDefaults && _jsx(TaskDefaultsSettings, { ownerEpoch: state.identity.ownerEpoch, readTaskDefaults: props.readTaskDefaults, saveTaskDefaults: props.saveTaskDefaults, revokeTaskDefaults: props.revokeTaskDefaults, pickTaskDirectory: props.pickTaskDirectory, subscribeTaskSetupOptions: props.subscribeTaskSetupOptions, onStatusChange: updateTaskSetupStatus }, state.identity.ownerEpoch), conflictStyle !== undefined && _jsxs("details", { className: css.card, children: [_jsx("summary", { children: t('conflictSaved') }), _jsx("p", { children: t('conflictHint') }), 'referenceCanvas' in conflictStyle
                                            ? _jsx(SubtitleControls, { fontStatus: state.fontStatus, onFontsOpen: () => { void props.loadFonts(); }, limits: state.limits, t: t, fonts: state.fonts, value: conflictStyle, disabled: true, onChange: () => { } })
                                            : 'canvas' in conflictStyle ? _jsx(CoverControls, { fontStatus: state.fontStatus, onFontsOpen: () => { void props.loadFonts(); }, limits: state.limits, t: t, fonts: state.fonts, value: conflictStyle, disabled: true, onChange: () => { } })
                                                : _jsx(EditingControls, { value: conflictStyle, t: t, disabled: true, onChange: () => { } })] }), state.metadataRead?.state === 'slow' && _jsxs("p", { role: "status", className: css.muted, children: [t('metadataSlow'), " (", state.metadataRead.stage, ")"] }), state.metadataRead?.state === 'error' && _jsxs("div", { role: "alert", className: css.error, children: [t('metadataReadFailed'), " (", state.metadataRead.stage, ")", _jsx(Button, { variant: "ghost", onClick: () => { void props.refresh(); }, children: t('refresh') })] }), draft === undefined && state.error === undefined && state.metadataRead?.state !== 'error' && _jsx("div", { className: css.loading, role: "status", "aria-label": t('working'), children: _jsx(StateDot, { state: "ongoing" }) }), _jsx("div", { id: `video-settings-module-${target.kind}-panel`, role: "tabpanel", "aria-labelledby": `video-settings-module-${target.kind}`, children: _jsx("div", { id: target.kind === 'cover' ? `video-settings-platform-${target.platform}-panel` : undefined, role: target.kind === 'cover' ? 'tabpanel' : undefined, "aria-labelledby": target.kind === 'cover' ? `video-settings-platform-${target.platform}` : undefined, children: _jsxs("div", { id: target.kind === 'cover' ? `video-settings-orientation-${target.orientation}-panel` : undefined, role: target.kind === 'cover' ? 'tabpanel' : undefined, "aria-labelledby": target.kind === 'cover' ? `video-settings-orientation-${target.orientation}` : undefined, children: [hasWorkMusic && _jsx("p", { role: "alert", className: css.error, children: t('workMusicInDefaults') }), _jsxs("div", { className: `${css.body} ${target.kind === 'subtitle' ? css.subtitleBody : target.kind === 'cover' ? css.coverBody : target.kind === 'editing' ? css.editingBody : ''}`, children: [_jsxs("div", { className: css.fields, children: [target.kind === 'cover' && _jsxs("div", { className: `${css.toolbar} ${css.coverToolbar}`, children: [_jsx(SegmentedControl, { id: "video-settings-platform", label: t('platform'), value: target.platform, disabled: busy, options: state.platforms.map(item => ({ value: item.id, label: item.label })), onChange: id => { if (validInputs())
                                                                                void props.select({ ...target, platform: id }); } }), _jsx(SegmentedControl, { id: "video-settings-orientation", label: t('orientation'), value: target.orientation, disabled: busy, options: [{ value: 'vertical', label: t('portrait') }, { value: 'horizontal', label: t('landscape') }], onChange: orientation => { if (validInputs())
                                                                                void props.select({ ...target, orientation }); } }), platform?.covers[target.orientation].upload === false && _jsx("p", { className: css.muted, children: t('unusedUpload') })] }), subtitleStyle !== undefined && _jsx(SubtitleControls, { fontStatus: state.fontStatus, onFontsOpen: () => { void props.loadFonts(); }, limits: state.limits, t: t, fonts: state.fonts, value: subtitleStyle, disabled: busy, onChange: patch => { void props.patch(patch); } }), coverStyle !== undefined && _jsx(CoverControls, { fontStatus: state.fontStatus, onFontsOpen: () => { void props.loadFonts(); }, limits: state.limits, t: t, fonts: state.fonts, value: coverStyle, disabled: busy, onChange: patch => { void props.patch(patch); }, titleContent: _jsxs("label", { className: css.field, children: [t('mainTitle'), _jsx(Input, { value: state.content.title ?? '', disabled: busy, onChange: event => { props.setContent({ ...state.content, title: event.currentTarget.value }); } })] }), subtitleContent: _jsxs("label", { className: css.field, children: [t('subTitle'), _jsx(Input, { value: state.content.subtitle ?? '', disabled: busy || !coverStyle.subtitle.enabled, onChange: event => { props.setContent({ ...state.content, subtitle: event.currentTarget.value }); } })] }) }), editingStyle !== undefined && _jsx(EditingControls, { value: editingStyle, t: t, disabled: busy, onChange: patch => { void props.patch(patch); } }), target.kind === 'editing' && _jsxs("section", { className: css.editingSection, "aria-label": t('editingLinks'), children: [_jsx("h3", { children: t('editingLinks') }), _jsxs("div", { className: css.editingLinks, children: [_jsx(Button, { variant: "outline", disabled: busy, onClick: () => { if (validInputs())
                                                                                        void props.select({ kind: 'subtitle' }); }, children: t('openSubtitleSettings') }), _jsx(Button, { variant: "outline", disabled: busy || state.platforms.length === 0, onClick: () => {
                                                                                        const first = state.platforms[0];
                                                                                        if (first !== undefined && validInputs())
                                                                                            void props.select({ kind: 'cover', platform: first.id, orientation: 'vertical' });
                                                                                    }, children: t('openCoverSettings') })] })] }), target.kind === 'subtitle' && _jsx("div", { className: css.card, children: _jsxs("label", { className: css.field, children: [t('sampleText'), _jsx(Input, { value: state.content.subtitleText ?? '', onChange: event => { props.setContent({ ...state.content, subtitleText: event.currentTarget.value }); } })] }) })] }, `${state.identity?.ownerEpoch}:${draft?.draftId}:${state.resetVersion}`), target.kind !== 'editing' && _jsxs("div", { className: css.previewColumn, children: [ratioWorkspace ? _jsx(SubtitleRatios, { workspace: ratioWorkspace, text: state.content.subtitleText ?? '', disabled: busy, t: t, onSelect: ratio => {
                                                                        if (!validInputs())
                                                                            return;
                                                                        ratioWorkspace.select(ratio);
                                                                    } }) : target.kind === 'cover' && coverStyle !== undefined ? _jsx(CoverDraftPreview, { current: coverStyle, adjacent: adjacentStyle, content: state.content, fonts: state.fonts, fontStatus: state.fontStatus, loadFonts: props.loadFonts, portraitSrc: portraitSrc, t: t, currentOrientation: target.orientation, guides: guides, onGuidesChange: setGuides, busy: busy }) : _jsx(MediaPreview, { media: previewSourceAccepted ? media : undefined, before: previewSourceAccepted ? before : undefined, labels: labels, guides: guides, onGuidesChange: setGuides, onTimeChange: setSeconds, handles: selectedPreview == null || draft === undefined || stale || media?.id !== selectedPreview.previewId ? []
                                                                        : measuredBoxes(selectedPreview, seconds).map(box => ({ key: `${draft.draftId}-${draft.version}-${box.role}`,
                                                                            position: { x: box.x, y: box.y }, width: box.width, height: box.height,
                                                                            label: t(box.role === 'title' ? 'mainTitle' : box.role === 'subtitle' ? 'subTitle' : 'subtitles'),
                                                                            onCommit: next => { void props.patch(positionPatch(draft, box, next)); } })), guideInset: subtitleStyle !== undefined ? { top: 0, bottom: 0, left: subtitleStyle.safeLeft * 100, right: subtitleStyle.safeRight * 100 }
                                                                        : coverStyle === undefined ? undefined : { top: coverStyle.safeInset * 100, bottom: coverStyle.safeInset * 100, left: coverStyle.safeInset * 100, right: coverStyle.safeInset * 100 }, hideThumbnail: target.kind === 'cover', accept: target.kind === 'cover' ? 'both' : 'video', busy: busy }), ratioWorkspace && !subtitleSampleReady && _jsx("p", { role: "status", className: css.muted, children: t(state.resourceStatus === 'unknown' ? 'resourcesNotLoaded' : state.resourceStatus === 'loading' ? 'resourcesLoading' : state.resourceStatus === 'error' ? 'resourcesError' : 'subtitleSampleUnavailable') }), ratioWorkspace && previewSourceAccepted && media !== undefined && _jsx(MediaPreview, { media: media, before: before, labels: labels, guides: false, guideInset: undefined, accept: "video", onGuidesChange: setGuides, onTimeChange: setSeconds, busy: busy }), media !== undefined && before === undefined && target.kind === 'subtitle' && _jsx("p", { className: css.muted, children: t('comparisonUnavailable') }), target.kind === 'cover' && previewSourceAccepted && media !== undefined && _jsx(MediaPreview, { media: media, before: undefined, labels: { ...labels, title: [t('renderedPreview'), stale ? t('previewPending') : undefined].filter(Boolean).join(' · ') }, guides: false, guideInset: undefined, onGuidesChange: setGuides, accept: "image", busy: busy, hideThumbnail: true, hideOriginal: true }), target.kind === 'cover' && !coverSampleReady && _jsx("p", { role: "status", className: css.muted, children: t(state.resourceStatus === 'unknown' ? 'resourcesNotLoaded' : state.resourceStatus === 'loading' ? 'resourcesLoading' : state.resourceStatus === 'error' ? 'resourcesError' : 'coverSampleUnavailable') }), target.kind === 'cover' && (state.adjacentBusy || state.adjacentFailed || adjacentMedia !== undefined) && _jsxs("div", { className: css.coverAdjacent, children: [_jsxs("h3", { children: [t('renderedPreview'), " \u00B7 ", t(target.orientation === 'vertical' ? 'landscape' : 'portrait')] }), state.adjacentBusy ? _jsx("p", { role: "status", children: t('previewing') })
                                                                            : state.adjacentFailed || adjacentMedia === undefined ? _jsx("p", { role: "status", className: css.muted, children: t('previewError') })
                                                                                : _jsx("img", { src: adjacentMedia.src, alt: adjacentMedia.caption }), !state.adjacentBusy && adjacentMedia !== undefined && state.adjacentPreviewStale === true
                                                                            && _jsx("p", { role: "status", className: css.muted, style: { gridColumn: 2 }, children: t('previewStale') })] }), syntheticPreview && _jsx("span", { className: css.muted, children: t('styleExample') }), previewWarnings.length > 0 && _jsx("p", { role: "status", className: css.error, children: previewWarnings.map(warning => warning === 'LOW_OR_MISSING_WORD_CONFIDENCE' ? t('wordConfidenceWarning') : warning).join(' · ') })] })] })] }) }) }), copyOpen && _jsxs("fieldset", { ref: copyPanel, tabIndex: -1, className: `${css.card} ${css.copyTargets}`, children: [_jsx("legend", { children: t('chooseTargets') }), _jsx("p", { className: css.muted, children: t('copyHint') }), _jsx("div", { className: css.copyOptions, children: state.platforms.flatMap(item => ['vertical', 'horizontal'].map(orientation => ({ kind: 'cover', platform: item.id, orientation, label: `${item.label} · ${t(orientation === 'vertical' ? 'portrait' : 'landscape')}` })))
                                                .filter(item => target.kind !== 'cover' || item.platform !== target.platform || item.orientation !== target.orientation)
                                                .map(item => _jsx(Checkbox, { label: item.label, checked: copyTargets.some(value => value.kind === 'cover' && value.platform === item.platform && value.orientation === item.orientation), onChange: checked => {
                                                    setCopyTargets(previous => checked
                                                        ? [...previous, { kind: 'cover', platform: item.platform, orientation: item.orientation }]
                                                        : previous.filter(value => value.kind !== 'cover' || value.platform !== item.platform || value.orientation !== item.orientation));
                                                } }, `${item.platform}-${item.orientation}`)) }), _jsx(Button, { disabled: busy || copyTargets.length === 0, onClick: () => { if (validInputs())
                                                void props.copy(copyTargets); }, children: t('copy') })] })] }), _jsxs("footer", { className: css.footer, children: [_jsxs("div", { className: css.footerStatus, children: [state.error !== undefined && !(state.error.code === 'READ_FAILED' && state.metadataRead?.state === 'error') && !(target.kind === 'editing' && ['RENDER_FAILED', 'DURATION_UNACHIEVABLE', 'CLIP_EDGE_CROSSES_WORD'].includes(state.error.code)) && _jsxs("div", { role: "alert", className: css.error, children: [errorText, _jsx(Button, { variant: "ghost", onClick: () => { void props.refresh(); }, children: t('refresh') })] }), target.kind !== 'editing' && mediaError && _jsx("p", { role: "alert", className: css.error, children: t('mediaFailed') }), draft !== undefined && _jsxs("span", { role: "status", className: css.muted, children: [[draftStatus, previewStatus].filter(Boolean).join(' · '), ratioWorkspace && !ratioWorkspace.saveDefault && _jsx("small", { className: css.saveUnavailable, children: t('ratioSaveUnavailable') })] })] }), _jsxs("div", { className: css.footerActions, children: [_jsx(Button, { variant: "ghost", disabled: busy || draft === undefined, onClick: () => { void props.reset(); }, children: t(target.kind === 'subtitle' ? 'resetSubtitle' : target.kind === 'editing' ? 'resetEditing' : 'resetCover') }), target.kind === 'cover' && _jsx(Button, { variant: "outline", disabled: busy, onClick: () => { setCopyOpen(!copyOpen); }, children: t('copy') }), target.kind !== 'editing' && _jsx(Button, { variant: "outline", disabled: busy || state.previewing || draft === undefined || state.resourceStatus === 'loading', onClick: () => {
                                                if (!validInputs())
                                                    return;
                                                void props.preview();
                                            }, children: t('preview') }), _jsx(Button, { disabled: busy || draft === undefined || (props.readSubtitleWorkspace !== undefined && target.kind === 'subtitle' && !ratioWorkspace) || hasWorkMusic || state.error?.code === 'WRITE_UNCERTAIN' || (!!ratioWorkspace && (!ratioWorkspace.saveDefault || state.error !== undefined)), onClick: () => {
                                                if (!validInputs())
                                                    return;
                                                if (ratioWorkspace) {
                                                    void ratioWorkspace.saveDefault?.(ratioWorkspace.selected);
                                                    return;
                                                }
                                                void props.saveDefault();
                                            }, children: t('saveDefault') })] })] })] })] }) });
}
const taskInput = (value) => ({
    enabled: value.enabled, materials: { ...value.materials }, output: { ...value.output },
    accounts: value.accounts.map(row => ({ ...row })), budget: { ...value.budget },
    publication: { platforms: [...value.publication.platforms], visibility: value.publication.visibility.map(row => ({ ...row })) },
    roleRights: value.roleRights.map(row => ({ ...row })), aiDisclosureAcknowledged: value.aiDisclosureAcknowledged,
});
const budgetFields = { perTask: 'perTaskUnits', perDay: 'perDayUnits', perMonth: 'perMonthUnits' };
function moneyInput(text) {
    if (!text.trim())
        return null;
    if (!/^[0-9]{1,18}(?:\.[0-9]{1,6})?$/.test(text))
        return undefined;
    const [whole, fraction = ''] = text.split('.');
    return (BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'))).toString();
}
function moneyText(units) {
    if (units === null)
        return '';
    const n = BigInt(units), fraction = (n % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
    return (n / 1000000n).toString() + (fraction ? '.' + fraction : '');
}
const budgetInputs = (value) => ({
    perTask: moneyText(value.budget.perTaskUnits), perDay: moneyText(value.budget.perDayUnits), perMonth: moneyText(value.budget.perMonthUnits),
});
const setupError = (reason) => {
    const code = reason instanceof Error ? reason.message : '';
    const messages = {
        MEMBER_CHANGED: '登录状态已变化，请在当前账号下重新读取设置。',
        TASK_DEFAULTS_CONFLICT: '设置已被其他页面修改。你的填写已保留，请重新读取已保存设置后核对。',
        TASK_DEFAULTS_INVALID: '设置中有不完整或无效的值，请检查后保存。',
        TASK_DEFAULTS_UNAVAILABLE: '一次设置暂不可用，请重新读取。',
        TASK_SETUP_OPTIONS_CHANGED: '平台或角色目录已变化，当前填写已保留，请重新读取后核对。',
    };
    return messages[code] ?? '操作结果未确认。你的填写已保留，请先重新读取已保存设置，避免重复提交。';
};
const knownRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value : {};
const readinessReason = (code) => {
    const messages = {
        MEDIA_MACOS_REQUIRED: '需要 macOS', MEDIA_NATIVE_ARM64_REQUIRED: '请使用原生 Apple Silicon 版本',
        MEDIA_OS_VERSION_UNKNOWN: '系统版本未确认', MEDIA_MACOS_13_REQUIRED: '需要 macOS 13 或更高版本',
        ASR_MACOS_14_REQUIRED: '语音识别需要 macOS 14 或更高版本',
        MEDIA_DIRECTORY_NOT_CONFIGURED: '尚未选择目录', MEDIA_DIRECTORY_UNAVAILABLE: '目录无法访问，请检查系统授权',
        MEDIA_DIRECTORY_CHANGED: '目录已变化，请重新选择', INSTALLED_ASR_DEPENDENCY_UNBOUND: '语音识别组件尚未核验',
        EDIT_DISK_SPACE_LOW: '磁盘可用空间不足', EDIT_DISK_SPACE_CHECK_FAILED: '磁盘空间尚未核验',
    };
    return typeof code === 'string' ? messages[code] ?? '检查未通过，请保留原记录并联系维护。' : '';
};
/** Read-only setup evidence; installation, inference and per-task disk checks stay distinct. */
export function MediaReadinessDetails({ value }) {
    const view = knownRecord(value);
    if (view.schemaVersion !== 1)
        return _jsx("p", { role: "status", children: "\u73AF\u5883\u5C1A\u672A\u68C0\u67E5\u3002" });
    const platform = knownRecord(view.platform), deps = knownRecord(view.dependencies), disk = knownRecord(view.disk);
    const state = (item) => item.state === 'READY' ? '可用' : item.state === 'NOT_CONFIGURED' ? '未设置' : '不可用';
    return _jsxs("div", { "aria-label": "\u73AF\u5883\u68C0\u67E5\u7ED3\u679C", children: [[['installation', '安装'], ['asr', '语音识别']].map(([key, label]) => {
                const item = knownRecord(platform[key]);
                return _jsxs("p", { children: [label, "\uFF1A", state(item), "\uFF08", key === 'installation' ? 'macOS 13 或更高版本' : 'macOS 14 或更高版本', "\uFF09", item.code ? '；' + readinessReason(item.code) : ''] }, key);
            }), _jsxs("p", { children: ["\u8BED\u97F3\u8BC6\u522B\u7EC4\u4EF6\uFF1A", state(deps), "\u3002\u672C\u9879\u68C0\u67E5\u4E0D\u4EE3\u8868\u5DF2\u7ECF\u5B8C\u6210\u771F\u5B9E\u8BED\u97F3\u8BC6\u522B\u3002"] }), (Array.isArray(view.directories) ? view.directories : []).map((raw, index) => {
                const row = knownRecord(raw), label = row.role === 'materials' ? '素材目录' : row.role === 'output' ? '输出目录' : row.role === 'storage' ? '临时存储' : '目录';
                return _jsxs("p", { children: [label, "\uFF1A", state(row), row.code ? '；' + readinessReason(row.code) : ''] }, index);
            }), _jsxs("p", { children: ["\u78C1\u76D8\u68C0\u67E5\uFF1A", state(disk), "\u3002\u5EFA\u8BAE\u4FDD\u7559 100 GB \u53EF\u7528\u7A7A\u95F4", disk.targetMet === true ? '，本次检查达到建议值' : disk.targetMet === false ? '，本次检查未达到建议值' : '，目前未确认', "\u3002"] }), (Array.isArray(disk.volumes) ? disk.volumes : []).map((raw, index) => {
                const volume = knownRecord(raw), bytes = volume.freeBytes;
                const free = typeof bytes === 'string' && /^[0-9]{1,30}$/.test(bytes) ? BigInt(bytes) : undefined;
                const hundredths = free === undefined ? undefined : free * 100n / 1000000000n;
                return _jsxs("p", { children: ["\u78C1\u76D8 ", index + 1, " \u5F53\u524D\u53EF\u7528\uFF1A", hundredths === undefined ? '未确认' : `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, '0')} GB`] }, index);
            }), _jsx("p", { children: "\u6BCF\u6B21\u4EFB\u52A1\u5199\u5165\u524D\u4ECD\u4F1A\u6309\u5B9E\u9645\u7D20\u6750\u3001\u4E34\u65F6\u6587\u4EF6\u548C\u8F93\u51FA\u9700\u6C42\u68C0\u67E5\u7A7A\u95F4\u3002" })] });
}
/** One saved member setting, CAS writes, explicit readback after uncertain outcomes. */
export function TaskDefaultsSettings(props) {
    const [view, setView] = useState();
    const [options, setOptions] = useState();
    const [draft, setDraft] = useState();
    const [amounts, setAmounts] = useState({ perTask: '', perDay: '', perMonth: '' });
    const [busy, setBusy] = useState(false), [uncertain, setUncertain] = useState(false);
    const [message, setMessage] = useState(), [readiness, setReadiness] = useState();
    const operation = useRef(), mounted = useRef(false);
    const optionsGeneration = useRef(0);
    const generation = useRef(0), current = useRef({ draft, amounts, ownerEpoch: props.ownerEpoch });
    current.current = { draft, amounts, ownerEpoch: props.ownerEpoch };
    const values = draft && { ...draft, budget: { ...draft.budget,
            perTaskUnits: moneyInput(amounts.perTask), perDayUnits: moneyInput(amounts.perDay), perMonthUnits: moneyInput(amounts.perMonth) } };
    const valid = values && Object.values(budgetFields).every(key => values.budget[key] !== undefined);
    const dirty = !!view && !!values && JSON.stringify(values) !== JSON.stringify(taskInput(view.taskDefaults));
    useEffect(() => { props.onStatusChange?.({ dirty, busy, uncertain }); }, [dirty, busy, uncertain, props.onStatusChange]);
    useEffect(() => props.subscribeTaskSetupOptions?.(() => {
        optionsGeneration.current++;
        setOptions(undefined);
    }), [props.subscribeTaskSetupOptions]);
    const read = async (inspect = false) => {
        if (operation.current || !props.readTaskDefaults)
            return;
        const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch;
        const optionsVersion = optionsGeneration.current;
        operation.current = control;
        setBusy(true);
        setMessage(undefined);
        setOptions(undefined);
        const before = current.current.draft;
        try {
            const result = await props.readTaskDefaults(inspect ? { includeMediaReadiness: true } : {}, AbortSignal.any([control.signal, AbortSignal.timeout(45000)]));
            if (!mounted.current || control.signal.aborted || generation.current !== sequence || current.current.ownerEpoch !== owner)
                return;
            if (optionsGeneration.current !== optionsVersion)
                throw Error('TASK_SETUP_OPTIONS_CHANGED');
            setView(result);
            setUncertain(false);
            setOptions(result.taskSetupOptions);
            if (inspect)
                setReadiness(result.mediaReadiness);
            // Explicit readback updates CAS without discarding the user's unsaved fields.
            if (!before) {
                setDraft(taskInput(result.taskDefaults));
                setAmounts(budgetInputs(result.taskDefaults));
            }
            setMessage(before ? '已重新读取保存值；当前填写已保留，请核对后保存。' : undefined);
        }
        catch (reason) {
            if (mounted.current && !control.signal.aborted && generation.current === sequence)
                setMessage(setupError(reason));
        }
        finally {
            if (operation.current === control) {
                operation.current = undefined;
                if (mounted.current)
                    setBusy(false);
            }
        }
    };
    useEffect(() => {
        mounted.current = true;
        setView(undefined);
        setDraft(undefined);
        setUncertain(false);
        setReadiness(undefined);
        setOptions(undefined);
        current.current.draft = undefined;
        void read();
        return () => { mounted.current = false; generation.current++; operation.current?.abort(); operation.current = undefined; };
    }, [props.ownerEpoch, props.readTaskDefaults]);
    const write = async (revoke) => {
        if (!mounted.current || operation.current || uncertain || !view || !draft || !values || (!revoke && (!valid || !dirty)))
            return;
        const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch;
        operation.current = control;
        setBusy(true);
        setMessage(undefined);
        try {
            const signal = AbortSignal.any([control.signal, AbortSignal.timeout(45000)]);
            const result = revoke
                ? await props.revokeTaskDefaults?.(view.taskDefaults.revision, signal)
                : await props.saveTaskDefaults?.(values, view.taskDefaults.revision, signal);
            if (!mounted.current || control.signal.aborted || sequence !== generation.current || current.current.ownerEpoch !== owner)
                return;
            if (!result)
                throw Error('TASK_DEFAULTS_UNAVAILABLE');
            setView(result);
            setReadiness(undefined);
            if (revoke)
                setDraft(value => value && ({ ...value, enabled: false }));
            else {
                setDraft(taskInput(result.taskDefaults));
                setAmounts(budgetInputs(result.taskDefaults));
            }
            setMessage(revoke ? '已撤销默认授权，原设置值保留。已提交的远端任务仍需按原记录查询。' : '设置已保存。');
        }
        catch (reason) {
            if (mounted.current && !control.signal.aborted && sequence === generation.current) {
                setUncertain(true);
                setMessage(setupError(reason));
            }
        }
        finally {
            if (operation.current === control) {
                operation.current = undefined;
                if (mounted.current)
                    setBusy(false);
            }
        }
    };
    const choose = async (key) => {
        if (operation.current || !props.pickTaskDirectory || !draft)
            return;
        const control = new AbortController(), sequence = ++generation.current, owner = props.ownerEpoch;
        operation.current = control;
        setBusy(true);
        try {
            const directory = await props.pickTaskDirectory(control.signal);
            if (mounted.current && !control.signal.aborted && sequence === generation.current && current.current.ownerEpoch === owner && directory)
                setDraft(value => value && ({ ...value, [key]: { directory, permissionRef: null } }));
        }
        catch (reason) {
            if (mounted.current && !control.signal.aborted && sequence === generation.current)
                setMessage(setupError(reason));
        }
        finally {
            if (operation.current === control) {
                operation.current = undefined;
                if (mounted.current)
                    setBusy(false);
            }
        }
    };
    if (!draft || !view)
        return _jsxs("section", { className: css.card, "aria-label": "\u4E00\u6B21\u8BBE\u7F6E", children: [_jsx("h3", { children: "\u4E00\u6B21\u8BBE\u7F6E" }), _jsx("p", { role: "status", children: message ?? '正在读取当前账号的设置…' }), _jsx("button", { type: "button", disabled: busy || !props.readTaskDefaults, onClick: () => read(), children: "\u91CD\u65B0\u8BFB\u53D6\u5DF2\u4FDD\u5B58\u8BBE\u7F6E" })] });
    const change = (patch) => { if (!busy && !uncertain)
        setDraft(value => value && ({ ...value, ...patch })); };
    const platforms = [...new Set([...(options?.platforms?.map(row => row.id) ?? []), ...draft.accounts.map(row => row.platform), ...draft.publication.platforms])];
    const roles = [...new Set([...(options?.roles?.map(row => row.id) ?? []), ...draft.roleRights.map(row => row.roleId)])];
    return _jsxs("details", { className: css.card, open: true, "aria-label": "\u4E00\u6B21\u8BBE\u7F6E", children: [_jsx("summary", { children: "\u4E00\u6B21\u8BBE\u7F6E" }), _jsx("p", { children: "\u5F53\u524D\u767B\u5F55\u8D26\u53F7\u7684\u7D20\u6750\u3001\u9884\u7B97\u4E0E\u4F7F\u7528\u504F\u597D\u3002\u89C6\u9891\u5B57\u5E55\u3001\u5C01\u9762\u548C\u526A\u8F91\u9ED8\u8BA4\u503C\u4F7F\u7528\u672C\u9875\u5DF2\u6709\u8BBE\u7F6E\u3002" }), _jsxs("fieldset", { disabled: busy || uncertain, children: [_jsxs("label", { children: [_jsx("input", { type: "checkbox", name: "enabled", checked: draft.enabled, onChange: event => change({ enabled: event.target.checked }) }), "\u542F\u7528\u4E00\u53E5\u8BDD\u4EFB\u52A1\u9ED8\u8BA4\u8BBE\u7F6E"] }), ['materials', 'output'].map(key => _jsxs("div", { className: css.field, children: [_jsxs("span", { children: [key === 'materials' ? '素材目录' : '输出目录', "\uFF1A", draft[key].directory ?? '未选择'] }), _jsxs("button", { type: "button", disabled: !props.pickTaskDirectory, onClick: () => choose(key), children: ["\u9009\u62E9", key === 'materials' ? '素材' : '输出', "\u76EE\u5F55"] }), _jsx("button", { type: "button", disabled: !draft[key].directory, onClick: () => change({ [key]: { directory: null, permissionRef: null } }), children: "\u6E05\u9664\u76EE\u5F55" })] }, key)), _jsx("p", { children: "\u9009\u62E9\u76EE\u5F55\u540E\u8BF7\u68C0\u67E5\u8BBF\u95EE\u6743\u9650\uFF1B\u7CFB\u7EDF\u6388\u6743\u53EF\u80FD\u53D8\u5316\uFF0C\u5B9E\u9645\u4EFB\u52A1\u8FD8\u4F1A\u91CD\u65B0\u6838\u9A8C\u3002" }), Object.keys(budgetFields).map(key => _jsxs("label", { className: css.field, children: [key === 'perTask' ? '单次预算' : key === 'perDay' ? '每日预算' : '每月预算', "\uFF08\u5143\uFF0C\u7559\u7A7A\u4E3A\u672A\u8BBE\u7F6E\uFF09", _jsx("input", { name: key, inputMode: "decimal", value: amounts[key], "aria-invalid": moneyInput(amounts[key]) === undefined, onChange: event => { if (!busy && !uncertain)
                                    setAmounts(value => ({ ...value, [key]: event.target.value })); } })] }, key)), _jsxs("label", { className: css.field, children: ["\u9884\u7B97\u65F6\u533A", _jsx("input", { name: "timeZone", value: draft.budget.timeZone ?? '', placeholder: "\u672A\u8BBE\u7F6E", onChange: event => change({ budget: { ...draft.budget, timeZone: event.target.value || null } }) })] }), _jsx("h4", { children: "\u8D26\u53F7\u4E0E\u53D1\u5E03\u504F\u597D" }), options?.platforms == null ? _jsx("p", { role: "status", children: "\u5E73\u53F0\u5217\u8868\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u6709\u9009\u62E9\u4FDD\u7559\u3002" })
                        : options.platforms.length === 0 && _jsx("p", { role: "status", children: "\u6682\u65E0\u53EF\u7528\u5E73\u53F0\uFF0C\u5DF2\u6709\u9009\u62E9\u4FDD\u7559\u3002" }), platforms.map(id => {
                        const supported = options?.platforms?.find(row => row.id === id), account = draft.accounts.find(row => row.platform === id);
                        const selected = draft.publication.platforms.includes(id), visibility = draft.publication.visibility.find(row => row.platform === id);
                        return _jsxs("fieldset", { children: [_jsx("legend", { children: supported?.label ?? id + '（当前不可用）' }), _jsxs("label", { children: ["\u8D26\u53F7\u7A33\u5B9A ID", _jsx("input", { name: 'account-' + id, value: account?.accountId ?? '', disabled: !supported, onChange: event => change({
                                                accounts: [...draft.accounts.filter(row => row.platform !== id), ...(event.target.value ? [{ platform: id, accountId: event.target.value }] : [])],
                                            }) })] }), _jsxs("label", { children: [_jsx("input", { type: "checkbox", name: 'publication-' + id, checked: selected, disabled: !supported?.visibility.length && !selected, onChange: event => change({
                                                publication: { platforms: event.target.checked ? [...draft.publication.platforms, id] : draft.publication.platforms.filter(value => value !== id),
                                                    visibility: draft.publication.visibility.filter(row => row.platform !== id) },
                                            }) }), "\u9ED8\u8BA4\u53D1\u5E03\u5230\u6B64\u5E73\u53F0"] }), _jsxs("label", { children: ["\u53EF\u89C1\u8303\u56F4", _jsxs("select", { name: 'visibility-' + id, value: visibility?.value ?? '', disabled: !supported || !selected, onChange: event => change({
                                                publication: { ...draft.publication, visibility: [...draft.publication.visibility.filter(row => row.platform !== id),
                                                        ...(event.target.value ? [{ platform: id, value: event.target.value }] : [])] },
                                            }), children: [_jsx("option", { value: "", children: "\u672A\u8BBE\u7F6E" }), visibility && !supported?.visibility.includes(visibility.value) && _jsx("option", { value: visibility.value, disabled: true, children: "\u539F\u9009\u62E9\uFF08\u5F53\u524D\u4E0D\u53EF\u7528\uFF09" }), supported?.visibility.map(value => _jsx("option", { value: value, children: value === 'PUBLIC' ? '公开' : '仅自己可见' }, value))] })] })] }, id);
                    }), _jsx("p", { children: "\u8D26\u53F7 ID \u7528\u4E8E\u8BC6\u522B\u8D26\u53F7\uFF0C\u4E0D\u4EE3\u8868\u5DF2\u767B\u5F55\u3002\u5B9E\u9645\u4EFB\u52A1\u4F1A\u6838\u9A8C\u8D26\u53F7\uFF1B\u660E\u786E\u8BF4\u201C\u5148\u4E0D\u53D1\u5E03\u201D\u4F1A\u8986\u76D6\u9ED8\u8BA4\u53D1\u5E03\u504F\u597D\u3002" }), _jsx("h4", { children: "\u8096\u50CF\u4E0E\u58F0\u97F3\u4F7F\u7528" }), options?.roles == null ? _jsx("p", { role: "status", children: "\u89D2\u8272\u5217\u8868\u6682\u4E0D\u53EF\u7528\uFF0C\u5DF2\u6709\u6388\u6743\u8BB0\u5F55\u4FDD\u7559\u3002" })
                        : options.roles.length === 0 && _jsx("p", { role: "status", children: "\u6682\u65E0\u5DF2\u914D\u7F6E\u89D2\u8272\uFF0C\u5DF2\u6709\u6388\u6743\u8BB0\u5F55\u4FDD\u7559\u3002" }), roles.map(id => {
                        const role = options?.roles?.find(row => row.id === id), saved = draft.roleRights.find(row => row.roleId === id);
                        const currentRevision = role && saved?.roleRevision === role.roleRevision;
                        return _jsxs("fieldset", { children: [_jsx("legend", { children: role?.name ?? id + '（当前不可用）' }), saved && !currentRevision && _jsx("p", { children: "\u539F\u6388\u6743\u5BF9\u5E94\u7684\u89D2\u8272\u7D20\u6750\u5DF2\u53D8\u5316\u6216\u672A\u786E\u8BA4\uFF0C\u8BF7\u91CD\u65B0\u6838\u5BF9\u3002" }), ['face', 'voice'].map(kind => _jsxs("label", { children: [_jsx("input", { type: "checkbox", name: 'role-' + id + '-' + kind, checked: saved?.[kind] === true && (!role || currentRevision === true), disabled: !role, onChange: event => change({ roleRights: [...draft.roleRights.filter(row => row.roleId !== id), {
                                                        roleId: id, roleRevision: role.roleRevision, face: currentRevision ? saved.face : false, voice: currentRevision ? saved.voice : false,
                                                        [kind]: event.target.checked,
                                                    }] }) }), kind === 'face' ? '我有权使用此角色的肖像' : '我有权使用此角色的声音'] }, kind))] }, id);
                    }), _jsxs("label", { children: [_jsx("input", { type: "checkbox", name: "aiDisclosure", checked: draft.aiDisclosureAcknowledged, onChange: event => change({ aiDisclosureAcknowledged: event.target.checked }) }), "\u6211\u5DF2\u4E86\u89E3\u751F\u6210\u5185\u5BB9\u9700\u6309\u5E73\u53F0\u8981\u6C42\u6807\u8BC6 AI \u5185\u5BB9"] })] }), _jsxs("div", { className: css.toolbar, children: [_jsx("button", { type: "button", disabled: busy || uncertain || !dirty || !valid || !props.saveTaskDefaults, onClick: () => write(false), children: "\u4FDD\u5B58\u8BBE\u7F6E" }), _jsx("button", { type: "button", disabled: busy || uncertain || !props.revokeTaskDefaults, onClick: () => write(true), children: "\u64A4\u9500\u9ED8\u8BA4\u6388\u6743" }), _jsx("button", { type: "button", disabled: busy || !props.readTaskDefaults, onClick: () => read(), children: "\u91CD\u65B0\u8BFB\u53D6\u5DF2\u4FDD\u5B58\u8BBE\u7F6E" }), _jsx("button", { type: "button", disabled: busy || dirty || uncertain || !props.readTaskDefaults, onClick: () => read(true), children: "\u68C0\u67E5\u5DF2\u4FDD\u5B58\u76EE\u5F55\u4E0E\u73AF\u5883" })] }), dirty && _jsx("p", { role: "status", children: "\u6709\u672A\u4FDD\u5B58\u7684\u4FEE\u6539\u3002" }), !valid && _jsx("p", { role: "alert", children: "\u9884\u7B97\u8BF7\u586B\u5199\u975E\u8D1F\u91D1\u989D\uFF0C\u6700\u591A\u516D\u4F4D\u5C0F\u6570\u3002" }), message && _jsx("p", { role: uncertain ? 'alert' : 'status', children: message }), readiness !== undefined && _jsx(MediaReadinessDetails, { value: readiness })] });
}
//# sourceMappingURL=VideoSettings.js.map