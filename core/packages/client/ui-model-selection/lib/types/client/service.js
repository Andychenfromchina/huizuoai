/**
 * ModelDirectoryResolver (`ctx.modelDirectories`): the root owner of per-session
 * {@link ModelDirectory} instances. Both selection entries (the /model popup
 * and the composer model seat) resolve their session's directory through
 * this service, which is what makes the dual entry one shared state.
 *
 * Per-session storage follows the client service pattern (InputTriggerService /
 * CommandUiRuntime): a lazy service-internal map whose entry is deleted by the
 * owning scope's disposer. The host `dsh-scope` ScopedLayers registry does
 * does not belong here: it derives scope from the host carrier mechanism
 * (object-keyed), while client scopes tag contexts with branded SessionId
 * strings, and it models global+shadow named registries — this is a
 * per-session singleton with no global layer to merge.
 */
import { Service } from '@deepseek-ai/cordis';
import { WeakMapWithValues } from '@deepseek-ai/dsh-util-values';
import { ModelCatalogDirectory } from "./catalog.js";
import { ModelDirectory } from "./directory.js";
/** The `ctx.modelDirectories` session model-selection service. */
export class ModelDirectoryResolver extends Service {
    static inject = ['sessions', 'remote', 'remote.session'];
    live = { directories: new WeakMapWithValues() };
    catalog;
    /**
     * @param ctx - owning root context (the service registers itself as `models`).
     */
    constructor(ctx) {
        super(ctx, 'modelDirectories');
        this.catalog = new ModelCatalogDirectory(ctx);
        // A provider can still be activating; its snapshot is already initialized.
        // The existing membership injection owns subsequent updates and cleanup.
        const access = ctx.get('modelDirectoryAccess', false)?.getSnapshot();
        if (access)
            this.catalog.setReadAccess(access.allowed, access.ownerKey, access.generation);
        else
            void this.catalog.load().catch(() => { });
        ctx.on('connection/reset', () => {
            this.catalog.resetGeneration();
            for (const directory of this.live.directories.values)
                directory.resetConnected();
        });
        ctx.remote.$on('llm/adapters-updated', () => { this.catalog.refresh(); });
        ctx.remote.$on('settings/document-updated', () => { this.catalog.refresh(); });
        ctx.remote.$on('credentials/record-updated', () => { this.catalog.refresh(); });
        ctx.remote.$on('credentials/reference-updated', () => { this.catalog.refresh(); });
    }
    /**
     * Adopt the optional membership owner's verified catalog access lifecycle.
     * @param allowed - whether model reads are currently permitted.
     * @param ownerKey - current verified member, or null.
     * @param generation - identity/access generation, not the display revision.
     */
    setReadAccess(allowed, ownerKey, generation) {
        if (!this.catalog.setReadAccess(allowed, ownerKey, generation))
            return;
        for (const directory of this.live.directories.values)
            directory.resetConnected();
    }
    /**
     * Resolve the per-session shared directory (lazy; the scope disposer
     * removes and disposes it). Unknown sessions fail loud.
     * @param sessionId - the owning session.
     * @returns the resident directory both entries share.
     */
    directoryFor(sessionId) {
        const { live } = this;
        const sessions = this.ctx.sessions;
        const actx = sessions.scope(sessionId);
        if (actx === undefined)
            throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no scope`);
        const binding = sessions.binding(sessionId);
        if (binding === undefined)
            throw new Error(`ui-model-selection: session "${String(sessionId)}" resolved no binding`);
        const existing = live.directories.get(binding);
        if (existing !== undefined)
            return existing;
        const directory = new ModelDirectory(this.ctx.remote.session, sessionId, () => sessions.subagentAddress(sessionId) === undefined, this.catalog, binding.session.projections.faceOf('modelSelection'));
        live.directories.set(binding, directory);
        actx.effect(() => () => {
            directory.dispose();
            live.directories.delete(binding);
        }, 'ui-model-selection: session directory');
        return directory;
    }
}
//# sourceMappingURL=service.js.map