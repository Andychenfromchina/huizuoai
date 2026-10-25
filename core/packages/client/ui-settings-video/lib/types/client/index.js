import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { VideoSettingsController, isGlobalDefaultDraft } from "./controller.js";
import { VideoSettingsPage } from "./VideoSettings.js";
import { AIConversation } from "./AIConversation.js";
import { VideoSettingsResult } from "./VideoSettingsResult.js";
import { en, zh } from "./locales.js";
import portraitSrc from "./portrait.js";
import { GenerationPlanLocation, generationEnvironmentView, isGenerationConcurrencyView } from "./GenerationSettings.js";
/** Dependencies used by settings, file intake and the existing conversation factory. */
export const inject = ['slots', 'locale', 'remote', 'remote.videoSettings', 'sessions', 'fileUpload', 'uiWorkspace', 'layout'];
/** @param ctx - client plugin context providing the generated Remote and UI services. */
export function apply(ctx) {
    const namespace = 'settings.video';
    ctx.effect(() => ctx.locale.register(namespace, 'zh', zh), 'video settings Chinese dictionary');
    ctx.effect(() => ctx.locale.register(namespace, 'en', en), 'video settings English dictionary');
    const t = ctx.locale.bind(namespace);
    const call = async (request, signal, service = ctx.remote.videoSettings) => {
        const traceId = (request.action === 'read' || request.action === 'readIdentity' ? request.traceId : undefined) ?? crypto.randomUUID(), started = performance.now();
        const input = request.action === 'read' || request.action === 'readIdentity' ? { ...request, traceId } : request;
        console.info('[HUIZUO_VIDEO_UI]', JSON.stringify({ schemaVersion: 1, correlationId: traceId, event: 'settings-rpc-send', action: request.action }));
        try {
            const response = await service.call(input, signal);
            if (!response.ok)
                throw new Error(response.error.code);
            return response.value;
        }
        finally {
            console.info('[HUIZUO_VIDEO_UI]', JSON.stringify({ schemaVersion: 1, correlationId: traceId, event: signal?.aborted ? 'settings-rpc-cancelled' : 'settings-rpc-settled', elapsedMs: performance.now() - started }));
        }
    };
    const uploadError = (error) => {
        const details = error.details;
        const code = details !== null && typeof details === 'object' && 'reason' in details && typeof details.reason === 'string'
            ? details.reason : error.code;
        const space = {};
        if (details !== null && typeof details === 'object')
            for (const key of ['requiredBytes', 'availableBytes']) {
                const value = Object.getOwnPropertyDescriptor(details, key)?.value;
                if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
                    space[key] = value;
            }
        return Object.assign(new Error(code), { videoSettingsError: { code, details: space } });
    };
    const controller = new VideoSettingsController(call);
    let generationPreferencesLifetime = new AbortController();
    const invalidateGenerationPreferences = () => { generationPreferencesLifetime.abort(); generationPreferencesLifetime = new AbortController(); };
    const roleMediaRevision = createSnapshotStore(0);
    let roleLifetime = new AbortController();
    const invalidateRoleMedia = () => {
        roleLifetime.abort();
        roleLifetime = new AbortController();
        roleMediaRevision.set(roleMediaRevision.getSnapshot() + 1);
    };
    ctx.effect(() => {
        const dispose = [
            ctx.remote.$on('settings/document-updated', invalidateRoleMedia),
            ctx.remote.$on('credentials/record-updated', invalidateRoleMedia),
            ctx.remote.$on('credentials/reference-updated', invalidateRoleMedia),
            ctx.remote.$on('llm/adapters-updated', invalidateRoleMedia),
            ctx.on('connection/reset', invalidateRoleMedia),
        ];
        return () => { dispose.forEach(fn => fn()); roleLifetime.abort(); generationPreferencesLifetime.abort(); };
    }, 'generation role media invalidations');
    let sessionId;
    let retained;
    const lifetime = new AbortController();
    const currentSession = () => ctx.sessions.list.getSnapshot().ids.find(id => (ctx.sessions.retainInfo(id).getSnapshot().retainedBy.mainView ?? 0) > 0);
    const ensureSession = async () => {
        if (sessionId !== undefined)
            return sessionId;
        const epoch = controller.state.getSnapshot().identity?.ownerEpoch;
        const id = currentSession() ?? await ctx.sessions.create();
        lifetime.signal.throwIfAborted();
        if (controller.state.getSnapshot().identity?.ownerEpoch !== epoch)
            throw new Error('MEMBER_CHANGED');
        sessionId = id;
        retained = ctx.sessions.retain(id, { source: 'videoSettings', signal: lifetime.signal });
        await retained.ready;
        return id;
    };
    const refresh = () => activePage === 'video' || activePage === 'generation-preferences'
        ? controller.refresh(undefined, false, true) : controller.refresh(sessionId ?? currentSession());
    const readConversation = () => {
        if (sessionId !== undefined)
            void (activePage === 'video' || activePage === 'generation-preferences'
                ? controller.refresh(undefined, false, true) : controller.refresh(sessionId, true));
    };
    let activePage;
    let activation = 0;
    const activatePage = async (page, draftId) => {
        activePage = page;
        const sequence = ++activation;
        await refresh();
        if (sequence !== activation || activePage !== page || controller.state.getSnapshot().metadataRead?.state === 'error' || controller.state.getSnapshot().error !== undefined)
            return;
        if (page === 'generation-preferences')
            return;
        if (page === 'generation' && draftId !== undefined) {
            await controller.selectGenerationDraft(draftId);
            return;
        }
        const draft = controller.state.getSnapshot().draft;
        if (page === 'generation' ? draft?.target.kind !== 'generation' : !isGlobalDefaultDraft(draft)
            || draft.target.kind === 'subtitle' && draft.target.ratio === undefined)
            await controller.select(page === 'generation' ? { kind: 'generation' } : { kind: 'subtitle', ratio: '9:16' }, page === 'generation' ? sessionId ?? currentSession() : undefined, page === 'video');
    };
    const activate = () => activatePage('video');
    const deactivatePage = (page) => {
        if (activePage !== page)
            return;
        activePage = undefined;
        activation++;
        controller.cancelReads();
        if (page === 'generation' || page === 'generation-preferences')
            invalidateGenerationPreferences();
    };
    const deactivate = () => deactivatePage('video');
    const loadMedia = async (preview, side = 'after') => {
        const epoch = controller.state.getSnapshot().identity?.ownerEpoch;
        if (epoch === undefined)
            throw new Error('MEMBER_CHANGED');
        const artifacts = preview.artifacts;
        const videos = artifacts.filter(item => item.kind === 'video');
        const video = videos.length === 1 ? videos[0] : undefined;
        const comparison = preview.target.kind === 'editing' ? preview.comparison?.[side] : undefined;
        const artifact = preview.target.kind === 'editing'
            ? artifacts.find(item => item.path === comparison?.artifactPath && item.sha256 === comparison.sha256
                && (comparison.parentSha256 === undefined || item.parentSha256 === comparison.parentSha256))
            : preview.target.kind !== 'cover'
                ? video === undefined ? undefined : artifacts.find(item => item.kind === 'preview' && item.path.endsWith('.mp4') && item.parentSha256 === video.sha256)
                    ?? (video.path.endsWith('.mp4') ? video : undefined)
                : artifacts.find(item => item.kind === 'preview');
        if (artifact === undefined || artifact.width === undefined || artifact.height === undefined)
            throw new Error('PREVIEW_MEDIA_MISSING');
        let src = artifact.displayUrl;
        if (src === undefined) {
            const response = await call({ action: 'artifact', ownerEpoch: epoch, previewId: preview.previewId, artifactPath: artifact.path });
            if (!response.ok || response.action !== 'artifact')
                throw new Error('PREVIEW_MEDIA_UNAVAILABLE');
            if (preview.target.kind !== 'cover' && response.mimeType !== 'video/mp4')
                throw new Error('PLAYABLE_PREVIEW_REQUIRED');
            src = `data:${response.mimeType};base64,${response.base64}`;
        }
        if (controller.state.getSnapshot().identity?.ownerEpoch !== epoch)
            throw new Error('MEMBER_CHANGED');
        return { id: preview.previewId, src, kind: preview.target.kind !== 'cover' ? 'video' : 'image',
            width: artifact.width, height: artifact.height, caption: t('previewCaption') };
    };
    const upload = async (file, signal) => {
        const id = await ensureSession();
        const epoch = controller.state.getSnapshot().identity?.ownerEpoch;
        const draftId = controller.state.getSnapshot().draft?.draftId;
        if (epoch === undefined)
            throw new Error('MEMBER_CHANGED');
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const assertSelection = () => {
            signal.throwIfAborted();
            const selected = controller.state.getSnapshot(), next = ctx.uiWorkspace.directoryAccess.getSnapshot();
            if (!access.allowed || !next.allowed || access.generation !== next.generation || access.ownerKey !== next.ownerKey
                || selected.identity?.ownerEpoch !== epoch)
                throw Error('MEMBER_CHANGED');
            if (selected.draft?.draftId !== draftId)
                throw Error('SOURCE_SELECTION_EXPIRED');
        };
        assertSelection();
        const receipt = await ctx.fileUpload.upload(id, file, file.name, signal, undefined, { purpose: 'media' });
        signal.throwIfAborted();
        if (!receipt.ok)
            throw uploadError(receipt.error);
        assertSelection();
        const response = await call({ action: 'bindSource', ownerEpoch: epoch, sessionId: id, receiptId: receipt.value.receiptId });
        signal.throwIfAborted();
        assertSelection();
        if (!response.ok || response.action !== 'bindSource')
            throw new Error('SOURCE_BIND_FAILED');
        if (response.ownerEpoch !== controller.state.getSnapshot().identity?.ownerEpoch
            || controller.state.getSnapshot().draft?.draftId !== draftId)
            throw new Error('SOURCE_SELECTION_EXPIRED');
        controller.setSource({ sourceId: response.source.sourceId });
    };
    const openAI = async (signal) => {
        const id = await ensureSession();
        signal.throwIfAborted();
        if (!await controller.bindContext(id))
            throw new Error('CONTEXT_BIND_FAILED');
        signal.throwIfAborted();
        const reference = ctx.sessions.retain(id, { source: 'videoSettings', signal });
        try {
            await reference.ready;
            signal.throwIfAborted();
            return reference;
        }
        catch (error) {
            reference.release();
            throw error;
        }
    };
    ctx.effect(() => {
        const access = ctx.uiWorkspace.directoryAccess;
        let previous = access.getSnapshot();
        return access.subscribe(() => {
            const current = access.getSnapshot();
            if (current.allowed === previous.allowed && current.ownerKey === previous.ownerKey && current.generation === previous.generation)
                return;
            previous = current;
            invalidateRoleMedia();
            invalidateGenerationPreferences();
            activation++;
            controller.invalidate();
            retained?.release();
            retained = undefined;
            sessionId = undefined;
            if (current.allowed && activePage !== undefined)
                void activatePage(activePage);
        });
    }, 'video settings member changes');
    ctx.effect(() => ctx.sessions.subscribeStatus((id, running) => {
        if (id === sessionId && !running)
            readConversation();
    }), 'video settings dialogue readback');
    ctx.effect(() => () => { lifetime.abort(); retained?.release(); controller.invalidate(); }, 'video settings lifetime');
    const closeAI = async () => { if (sessionId !== undefined)
        await controller.bindContext(sessionId, true); };
    const taskDefaultsRequest = async (request, callerSignal) => {
        const reading = request.action === 'readTaskDefaults', optionsRevision = roleMediaRevision.getSnapshot();
        const signal = AbortSignal.any([callerSignal, lifetime.signal, ...(reading ? [roleLifetime.signal] : [])]);
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot(), identity = controller.state.getSnapshot().identity;
        const service = ctx.remote.videoSettings;
        const serviceIdentity = Reflect.get(service, Symbol.for('cordis.original')) ?? service;
        const current = () => {
            if (reading && roleMediaRevision.getSnapshot() !== optionsRevision)
                throw Error('TASK_SETUP_OPTIONS_CHANGED');
            signal.throwIfAborted();
            const next = ctx.uiWorkspace.directoryAccess.getSnapshot(), owner = controller.state.getSnapshot().identity;
            const nextService = ctx.remote.videoSettings;
            if (!identity || !access.allowed || !access.ownerKey || !next.allowed || next.generation !== access.generation
                || next.ownerKey !== access.ownerKey || owner?.ownerKey !== identity.ownerKey || owner.ownerEpoch !== identity.ownerEpoch
                || request.ownerEpoch !== identity.ownerEpoch
                || (Reflect.get(nextService, Symbol.for('cordis.original')) ?? nextService) !== serviceIdentity)
                throw Error('MEMBER_CHANGED');
        };
        current();
        const response = await call(request, signal, service).catch(reason => { current(); throw reason; });
        current();
        if (!response.ok)
            throw Error(response.error.code);
        if (!['readTaskDefaults', 'saveTaskDefaults', 'revokeTaskDefaults'].includes(response.action)
            || response.action !== request.action || !('taskDefaults' in response) || response.ownerKey !== identity.ownerKey
            || response.ownerEpoch !== identity.ownerEpoch || !/^[a-f0-9]{64}$/.test(response.taskDefaults.revision)
            || !Number.isSafeInteger(response.taskDefaults.revocationRevision) || response.taskDefaults.revocationRevision < 0)
            throw Error('TASK_DEFAULTS_UNCONFIRMED');
        return { taskDefaults: response.taskDefaults, ...('mediaReadiness' in response ? { mediaReadiness: response.mediaReadiness } : {}),
            ...(response.action === 'readTaskDefaults' ? { taskSetupOptions: response.taskSetupOptions ?? { platforms: null, roles: null } } : {}) };
    };
    const taskOwnerEpoch = () => {
        const epoch = controller.state.getSnapshot().identity?.ownerEpoch;
        if (!epoch)
            throw Error('MEMBER_CHANGED');
        return epoch;
    };
    const taskDefaultsActions = {
        subscribeTaskSetupOptions: listener => roleMediaRevision.subscribe(listener),
        readTaskDefaults: (options, signal) => taskDefaultsRequest({ action: 'readTaskDefaults', ownerEpoch: taskOwnerEpoch(), ...options }, signal),
        saveTaskDefaults: (settings, expectedRevision, signal) => taskDefaultsRequest({
            action: 'saveTaskDefaults', ownerEpoch: taskOwnerEpoch(), expectedRevision, settings,
        }, signal),
        revokeTaskDefaults: (expectedRevision, signal) => taskDefaultsRequest({
            action: 'revokeTaskDefaults', ownerEpoch: taskOwnerEpoch(), expectedRevision,
        }, signal),
        pickTaskDirectory: async (signal) => {
            const access = ctx.uiWorkspace.directoryAccess.getSnapshot(), epoch = taskOwnerEpoch();
            signal.throwIfAborted();
            if (!access.allowed)
                throw Error('MEMBER_CHANGED');
            const directory = await ctx.uiWorkspace.pickDirectory();
            signal.throwIfAborted();
            const next = ctx.uiWorkspace.directoryAccess.getSnapshot();
            if (!next.allowed || next.generation !== access.generation || next.ownerKey !== access.ownerKey || taskOwnerEpoch() !== epoch)
                throw Error('MEMBER_CHANGED');
            return directory;
        },
    };
    const injected = (page = 'video') => {
        const edit = (action) => {
            if (page === 'video' && (activePage !== 'video' || !isGlobalDefaultDraft(controller.state.getSnapshot().draft)))
                return Promise.reject(new Error('DEFAULT_DRAFT_REQUIRED'));
            return action();
        };
        const previewDefault = async () => {
            if (page !== 'video') {
                await edit(() => controller.preview());
                return;
            }
            const entered = controller.state.getSnapshot().draft?.draftId;
            if (!await controller.loadResources('capabilities'))
                return;
            const state = controller.state.getSnapshot(), draft = state.draft;
            if (!draft || draft.draftId !== entered || !isGlobalDefaultDraft(draft))
                return;
            const sampleId = draft.target.kind === 'cover' ? 'classic-cover-sample' :
                draft.target.kind === 'subtitle' && draft.target.ratio && draft.target.ratio !== '9:16' ?
                    'classic-subtitle-sample-' + draft.target.ratio.replace(':', 'x') : 'classic-subtitle-sample';
            if (state.sampleAvailability?.status !== 'AVAILABLE' || !state.samples.some(s => s.sampleId === sampleId))
                return;
            controller.setSource({ sampleId });
            controller.setClip(undefined);
            await edit(() => controller.preview());
        };
        return {
            ...taskDefaultsActions,
            hooks: { videoSettings: controller.state }, activate, deactivate, refresh,
            loadFonts: () => controller.loadResources('fonts').then(() => { }),
            readSubtitleWorkspace: () => {
                const state = controller.state.getSnapshot(), draft = state.draft;
                const drafts = controller.subtitleStyles();
                if (page !== 'video' || !isGlobalDefaultDraft(draft) || draft.target.kind !== 'subtitle'
                    || draft.target.ratio === undefined || !drafts)
                    return;
                const selected = draft.target.ratio;
                const font = state.fonts.find(font => font.fontId === drafts[selected].style.fontId && font.available);
                return {
                    selected, drafts, portraitSrc, fontFamily: font?.family ?? '',
                    select: ratio => { void controller.select({ kind: 'subtitle', ratio }, undefined, true); },
                    preview: () => { void previewDefault(); },
                    previewAvailable: state.resourceStatus !== 'loading',
                    saveDefault: ratio => {
                        const current = controller.state.getSnapshot().draft;
                        if (current?.target.kind !== 'subtitle' || current.target.ratio !== ratio)
                            return Promise.reject(new Error('DRAFT_SELECTION_MISMATCH'));
                        return edit(() => controller.saveDefault());
                    },
                };
            },
            readCoverStyle: target => controller.coverStyle(target),
            hasUnsavedChanges: () => controller.hasUnsavedDrafts(),
            registerLeaveGuard: guard => {
                const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
                return ctx.layout.registerNavigationGuard(() => {
                    const current = ctx.uiWorkspace.directoryAccess.getSnapshot();
                    // Permission loss or a different member must never be held by the old member's draft.
                    if (!current.allowed || current.generation !== access.generation || current.ownerKey !== access.ownerKey)
                        return true;
                    return !controller.hasPendingOperation() && guard();
                });
            },
            select: target => page === 'video' && target.kind === 'generation' ? Promise.reject(new Error('DEFAULT_DRAFT_REQUIRED'))
                : controller.select(page === 'video' && target.kind === 'subtitle' ? { ...target, ratio: target.ratio ?? '9:16' } : target, page === 'generation' ? sessionId ?? currentSession() : undefined, page === 'video'),
            patch: patch => edit(() => controller.patch(patch)), reset: () => edit(() => controller.reset()), copy: targets => edit(() => controller.copy(targets)),
            preview: previewDefault, saveDefault: () => edit(() => controller.saveDefault()),
            applyTask: () => page === 'video' ? Promise.reject(new Error('INVALID_REQUEST')) : controller.applyTask(),
            setContent: content => { controller.setContent(content); }, setSource: source => { controller.setSource(source); },
            setClip: clip => { controller.setClip(clip); },
            loadMedia, upload, openAI,
            closeAI,
        };
    };
    ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main', key: 'video', locale: namespace,
        children: { 'settings.video.localMaterials': { kind: 'single', scope: 'root' } },
        inject: () => {
            const actions = injected();
            return { ...actions, hooks: { ...actions.hooks, memberAccess: ctx.uiWorkspace.directoryAccess }, close: () => ctx.layout.selectPanel(null) };
        },
    }, VideoSettingsPage));
    const activateGeneration = (draftId) => activatePage('generation', draftId);
    const deactivateGeneration = () => deactivatePage('generation');
    const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
    const publicKey = (value) => JSON.stringify(value, (_key, row) => object(row)
        ? Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]])) : row);
    const exact = (value, keys) => object(value)
        && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
    const accessKey = () => {
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        if (!access.allowed || !access.ownerKey)
            throw new Error('MEMBER_CHANGED');
        return publicKey([access.generation, access.ownerKey, roleMediaRevision.getSnapshot()]);
    };
    const readRoles = async (query, signal) => {
        signal.throwIfAborted();
        const key = accessKey();
        const response = await fetch('/api/baishang/characters' + query, { credentials: 'same-origin', cache: 'no-store', signal });
        const body = await response.json();
        signal.throwIfAborted();
        if (key !== accessKey())
            throw new Error('MEMBER_CHANGED');
        if (!response.ok || !object(body) || body.ok !== true)
            throw new Error('PREVIEW_UNAVAILABLE');
        return body;
    };
    const loadRoles = async (callerSignal) => {
        const signal = AbortSignal.any([callerSignal, roleLifetime.signal]);
        const key = accessKey();
        const body = await readRoles('', signal);
        if (!text(body.revision) || !object(body.config) || !Array.isArray(body.config.characters))
            throw new Error('ROLE_CATALOG_INVALID');
        const characters = body.config.characters;
        if (characters.some(role => !object(role) || !text(role.id) || typeof role.name !== 'string')
            || new Set(characters.map((role) => role.id)).size !== characters.length)
            throw new Error('ROLE_CATALOG_INVALID');
        // Use the existing public-config projection; a saved selection is not current authority.
        let providers = [];
        if (characters.some((role) => role.providerSelection !== undefined)) {
            try {
                const config = await readRoles('?view=public-config', signal);
                if (object(config.data) && Array.isArray(config.data.providers))
                    providers = config.data.providers;
            }
            catch {
                signal.throwIfAborted();
            }
        }
        // Reuse the saved member default. This public read never retrieves a credential value.
        let defaultProvider;
        try {
            const response = await fetch('/api/baishang/video-providers', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
            const config = await response.json();
            signal.throwIfAborted();
            if (key !== accessKey())
                throw new Error('MEMBER_CHANGED');
            if (response.ok && object(config) && config.ok === true && Array.isArray(config.providers)) {
                const profile = config.providers.find((item) => object(item) && item.id === config.defaultConfigId);
                if (object(profile) && profile.kind === 'volcengine-ark' && object(profile.credential) && profile.credential.configured === true
                    && text(profile.id) && text(profile.revision) && text(profile.model)
                    && (profile.endpointId === null || text(profile.endpointId)))
                    defaultProvider = { configId: profile.id, revision: profile.revision, model: profile.model, endpointId: profile.endpointId };
            }
        }
        catch {
            signal.throwIfAborted();
        }
        if (key !== accessKey())
            throw new Error('MEMBER_CHANGED');
        const roles = characters.map((role) => {
            const id = role.id, image = role.referenceImage, assets = role.publicAssets, selection = role.providerSelection;
            const imageUrl = object(image) && typeof image.sha256 === 'string' && /^[a-f0-9]{64}$/.test(image.sha256)
                && image.url === '/api/baishang/characters/reference-image/' + encodeURIComponent(id) + '?v=' + image.sha256 ? image.url : undefined;
            const scopeKeys = ['region', 'project', 'identityRef', 'managementCredentialVersionRef'];
            const validSelection = exact(selection, ['configId', 'revision', 'credentialRef', 'scope'])
                && [selection.configId, selection.revision, selection.credentialRef].every(text)
                && exact(selection.scope, scopeKeys) && Object.values(selection.scope).every(text);
            const binding = validSelection ? { configId: selection.configId, revision: selection.revision, credentialRef: selection.credentialRef } : undefined;
            const current = validSelection && providers.some(provider => object(provider) && provider.configured === true
                && publicKey({ configId: provider.configId, revision: provider.revision, credentialRef: provider.credentialRef, scope: provider.scope }) === publicKey(selection));
            const bound = current && object(assets) && publicKey(assets.binding) === publicKey(binding) && publicKey(assets.scope) === publicKey(selection.scope);
            const preview = (item, kind, usage) => {
                if (!bound || !object(item) || item.status !== 'ACTIVE' || typeof item.assetId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(item.assetId)
                    || !exact(item.previewRef, ['kind', 'assetId', 'usage']) || item.previewRef.kind !== kind
                    || item.previewRef.assetId !== item.assetId || item.previewRef.usage !== usage)
                    return;
                return { kind, assetId: item.assetId, usage, binding, scope: selection.scope };
            };
            const imagePreview = preview(object(assets) ? assets.avatar : undefined, 'avatar', 'image');
            const audioPreview = preview(object(assets) ? assets.voice : undefined, 'audio', 'audio');
            const voice = object(assets) && object(assets.voice) ? assets.voice : undefined;
            return { id, name: role.name,
                ...(typeof role.description === 'string' ? { description: role.description } : {}),
                ...(imageUrl ? { imageUrl } : {}), ...(imagePreview ? { imagePreview } : {}), ...(audioPreview ? { audioPreview } : {}),
                ...(typeof voice?.name === 'string' ? { voiceName: voice.name } : {}) };
        });
        return { revision: body.revision, accessKey: key, roles, ...(defaultProvider ? { defaultProvider } : {}) };
    };
    const loadRolePreview = async (catalog, roleId, usage, callerSignal) => {
        const signal = AbortSignal.any([callerSignal, roleLifetime.signal]);
        const role = catalog.roles.find(item => item.id === roleId);
        const input = usage === 'image' ? role?.imagePreview : role?.audioPreview;
        if (!input || catalog.accessKey !== accessKey())
            throw new Error('PREVIEW_UNAVAILABLE');
        const assertCatalog = async () => {
            const next = await loadRoles(signal);
            if (next.accessKey !== catalog.accessKey || next.revision !== catalog.revision
                || publicKey(next.roles.find(item => item.id === roleId)) !== publicKey(role))
                throw new Error('PREVIEW_UNAVAILABLE');
        };
        await assertCatalog();
        const query = new URLSearchParams({ view: 'public-preview', input: JSON.stringify(input) });
        if (new TextEncoder().encode(query.toString()).length > 8192)
            throw new Error('PREVIEW_UNAVAILABLE');
        const body = await readRoles('?' + query, signal), result = body.data;
        if (!object(result) || result.status !== 'AVAILABLE' || result.kind !== input.kind || result.assetId !== input.assetId || result.usage !== input.usage
            || publicKey(result.binding) !== publicKey(input.binding) || publicKey(result.scope) !== publicKey(input.scope)
            || typeof result.url !== 'string' || !result.url.trim())
            throw new Error('PREVIEW_UNAVAILABLE');
        const expiresAt = result.expiresAt == null ? null : typeof result.expiresAt === 'string' ? Date.parse(result.expiresAt) : NaN;
        const url = new URL(result.url, window.location.href);
        if (url.username || url.password || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.origin === window.location.origin))
            || (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())))
            throw new Error('PREVIEW_UNAVAILABLE');
        await assertCatalog();
        signal.throwIfAborted();
        if (expiresAt !== null && expiresAt <= Date.now())
            throw new Error('PREVIEW_UNAVAILABLE');
        return { url: url.href, expiresAt, signal };
    };
    const uploadReference = async (file, signal) => {
        const id = await ensureSession();
        const epoch = controller.state.getSnapshot().identity?.ownerEpoch;
        const draftId = controller.state.getSnapshot().draft?.draftId;
        if (epoch === undefined)
            throw new Error('MEMBER_CHANGED');
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot();
        const assertSelection = () => {
            signal.throwIfAborted();
            const selected = controller.state.getSnapshot(), next = ctx.uiWorkspace.directoryAccess.getSnapshot();
            if (!access.allowed || !next.allowed || access.generation !== next.generation || access.ownerKey !== next.ownerKey
                || selected.identity?.ownerEpoch !== epoch)
                throw Error('MEMBER_CHANGED');
            if (selected.draft?.draftId !== draftId)
                throw Error('SOURCE_SELECTION_EXPIRED');
        };
        assertSelection();
        const receipt = await ctx.fileUpload.upload(id, file, file.name, signal, undefined, { purpose: 'media' });
        signal.throwIfAborted();
        if (!receipt.ok)
            throw uploadError(receipt.error);
        assertSelection();
        const response = await call({ action: file.type.startsWith('audio/') ? 'bindAudioSource' : 'bindSource',
            ownerEpoch: epoch, sessionId: id, receiptId: receipt.value.receiptId });
        signal.throwIfAborted();
        assertSelection();
        if (!response.ok || (response.action !== 'bindSource' && response.action !== 'bindAudioSource'))
            throw new Error('SOURCE_BIND_FAILED');
        const current = controller.state.getSnapshot();
        if (current.identity?.ownerEpoch !== epoch || current.draft?.draftId !== draftId)
            throw new Error('SOURCE_SELECTION_EXPIRED');
        const source = response.source;
        await controller.updatePlan(plan => ({ references: [...plan.references, { sourceId: source.sourceId, kind: source.kind }] }));
    };
    const inspectPlan = () => controller.inspectPlan();
    const memberPreferenceRequest = async (request, callerSignal, errorPrefix, readOwnerEpoch) => {
        const signal = AbortSignal.any([callerSignal, lifetime.signal, generationPreferencesLifetime.signal]);
        const access = ctx.uiWorkspace.directoryAccess.getSnapshot(), identity = controller.state.getSnapshot().identity;
        const generation = request.action !== 'read';
        const service = ctx.remote.videoSettings;
        const current = () => {
            signal.throwIfAborted();
            const next = ctx.uiWorkspace.directoryAccess.getSnapshot(), owner = controller.state.getSnapshot().identity;
            // Directory ownerKey is the member ID; settings ownerKey is the Host account digest.
            if (!identity || !access.allowed || !next.allowed || !access.ownerKey
                || next.ownerKey !== access.ownerKey
                || owner?.ownerKey !== identity.ownerKey
                || (generation ? request.ownerEpoch !== identity.ownerKey
                    : owner.ownerEpoch !== identity.ownerEpoch || readOwnerEpoch !== identity.ownerEpoch))
                throw new Error('MEMBER_CHANGED');
        };
        current();
        const response = await call(request, signal, service);
        current();
        if (response.action !== request.action)
            throw new Error(errorPrefix + '_UNCONFIRMED');
        if (!response.ok)
            throw new Error(response.error.code);
        if (response.ownerKey !== identity.ownerKey || response.ownerEpoch !== (generation ? identity.ownerKey : identity.ownerEpoch)
            || !text(response.defaultsRevision))
            throw new Error(errorPrefix + '_UNCONFIRMED');
        return response;
    };
    const readGenerationReadiness = async (signal) => {
        const ownerEpoch = controller.state.getSnapshot().identity?.ownerEpoch;
        if (!ownerEpoch)
            throw new Error('MEMBER_CHANGED');
        const response = await memberPreferenceRequest({ action: 'read', projection: 'generation' }, signal, 'GENERATION_READINESS', ownerEpoch);
        return generationEnvironmentView('generationReadiness' in response ? response.generationReadiness : undefined);
    };
    const concurrencyRequest = async (request, signal) => {
        const response = await memberPreferenceRequest(request, signal, 'GENERATION_CONCURRENCY');
        if (!('generationConcurrency' in response) || !isGenerationConcurrencyView(response.generationConcurrency, response.ownerEpoch))
            throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED');
        const value = response.generationConcurrency;
        if (request.action === 'saveGenerationConcurrency' && value.maxConcurrent !== request.maxConcurrent)
            throw new Error('GENERATION_CONCURRENCY_UNCONFIRMED');
        // Project only the public fields; neither a native event nor account secrets are settings data.
        return { ownerEpoch: value.ownerEpoch, revision: value.revision, maxConcurrent: value.maxConcurrent,
            effectiveMaxConcurrent: value.effectiveMaxConcurrent, verifiedProviderLimit: value.verifiedProviderLimit };
    };
    const readGenerationConcurrency = signal => {
        const ownerEpoch = controller.state.getSnapshot().identity?.ownerKey;
        if (!ownerEpoch)
            return Promise.reject(new Error('MEMBER_CHANGED'));
        return concurrencyRequest({ action: 'readGenerationConcurrency', ownerEpoch }, signal);
    };
    const saveGenerationConcurrency = ({ ownerEpoch, expectedRevision, maxConcurrent, signal }) => {
        if (!/^[a-f0-9]{64}$/.test(expectedRevision)
            || !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1)
            return Promise.reject(new Error('GENERATION_CONCURRENCY_UNCONFIRMED'));
        return concurrencyRequest({ action: 'saveGenerationConcurrency', ownerEpoch, expectedRevision, maxConcurrent }, signal);
    };
    // Retain the original private callbacks; the global slot receives only non-plan preferences.
    const generationActions = () => ({ ...injected('generation'), activate: activateGeneration, deactivate: deactivateGeneration, inspectPlan, loadRoles, loadRolePreview, uploadReference, readGenerationReadiness, readGenerationConcurrency, saveGenerationConcurrency,
        hooks: { videoSettings: controller.state, roleMediaRevision },
        updatePlan: change => controller.updatePlan(change) });
    const activateGenerationPreferences = () => activatePage('generation-preferences');
    const deactivateGenerationPreferences = () => deactivatePage('generation-preferences');
    ctx.slots.inject('settings.characters.plan', () => ctx.slots.register({
        name: 'settings.characters.plan', locale: namespace,
        inject: () => {
            const actions = generationActions();
            return { hooks: { videoSettings: actions.hooks.videoSettings },
                activate: activateGenerationPreferences, deactivate: deactivateGenerationPreferences,
                readGenerationReadiness: actions.readGenerationReadiness,
                readGenerationConcurrency: actions.readGenerationConcurrency,
                saveGenerationConcurrency };
        },
    }, GenerationPlanLocation));
    ctx.slots.inject('settings.generation.conversation', () => ctx.slots.register({
        name: 'settings.generation.conversation',
    }, AIConversation));
    const loadRecordedPreview = async (ref) => {
        if (controller.state.getSnapshot().identity?.ownerEpoch !== ref.ownerEpoch)
            throw new Error('MEMBER_CHANGED');
        const result = await call({ action: 'read', projection: 'metadata', draftId: ref.draftId });
        if (!result.ok || result.action !== 'read' || result.ownerEpoch !== ref.ownerEpoch
            || result.draft?.version !== ref.version || result.draft.preview?.previewId !== ref.previewId)
            throw new Error('PREVIEW_EXPIRED');
        return loadMedia(result.draft.preview);
    };
    ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: 'video_settings',
        locale: namespace, inject: () => ({ loadRecordedPreview, onSettled: readConversation }),
    }, VideoSettingsResult));
    ctx.slots.inject('settings.video.conversation', () => ctx.slots.register({ name: 'settings.video.conversation' }, AIConversation));
}
//# sourceMappingURL=index.js.map