import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
/** Default video styles, preview and save actions in the native main panel. */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
        if (busy || state.error?.code === 'WRITE_UNCERTAIN')
            return false;
        if (!validInputs())
            return false;
        if ((props.hasUnsavedChanges?.() ?? draft?.dirty) || videoPanel.current?.querySelector('input[data-uncommitted="true"]'))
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
                    }) }), _jsxs("div", { ref: videoPanel, className: css.videoPanel, hidden: localMaterialsOpen, children: [_jsxs("div", { className: css.videoScroll, children: [conflictStyle !== undefined && _jsxs("details", { className: css.card, children: [_jsx("summary", { children: t('conflictSaved') }), _jsx("p", { children: t('conflictHint') }), 'referenceCanvas' in conflictStyle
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
//# sourceMappingURL=VideoSettings.js.map