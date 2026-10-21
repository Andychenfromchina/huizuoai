/** One Host-generation model catalog shared by every Session selector. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
/** Loads at most one model catalog for the current Host generation. */
export class ModelCatalogDirectory {
    ctx;
    /** Current shared catalog value and load lifecycle. */
    store = createSnapshotStore({
        value: null,
        status: 'idle',
        error: null,
    });
    reasoning = new Map();
    /**
     * Read the last advertised reasoning metadata, including unavailable models.
     * @param selection - provider and model whose effort is displayed.
     * @returns reasoning metadata observed during this Host generation.
     */
    reasoningFor(selection) {
        return this.reasoning.get(JSON.stringify([selection.provider, selection.model]));
    }
    generation = 0;
    inflight;
    access = { allowed: true, ownerKey: null, generation: '' };
    /**
     * @param ctx - the providing plugin's context, whose `remote.session`
     * namespace carries the Host-generation catalog.
     */
    constructor(ctx) {
        this.ctx = ctx;
    }
    /**
     * Return the current generation's catalog, sharing its one in-flight load.
     * @returns the loaded global catalog.
     */
    load() {
        if (!this.access.allowed)
            return Promise.reject(new Error('Model catalog read access unavailable.'));
        const state = this.store.getSnapshot();
        if (state.status === 'ready' && state.value !== null)
            return Promise.resolve(state.value);
        if (this.inflight !== undefined)
            return this.inflight;
        const generation = this.generation;
        this.store.update((draft) => {
            draft.status = 'loading';
            draft.error = null;
        });
        const operation = this.ctx.remote.session.modelCatalog().then((response) => {
            if (!response.ok) {
                throw new Error(`${response.error.code}: ${response.error.message}`);
            }
            if (generation === this.generation) {
                for (const group of response.value.groups) {
                    for (const model of group.models) {
                        this.reasoning.set(JSON.stringify([group.id, model.id]), model.reasoning);
                    }
                }
                this.store.set({ value: response.value, status: 'ready', error: null });
            }
            return response.value;
        }).catch((error) => {
            if (generation === this.generation) {
                this.store.update((draft) => {
                    draft.status = 'error';
                    draft.error = error instanceof Error ? error.message : String(error);
                });
            }
            throw error;
        }).finally(() => {
            if (generation === this.generation && this.inflight === operation)
                this.inflight = undefined;
        });
        this.inflight = operation;
        return operation;
    }
    /**
     * Bind a verified membership lifecycle without requiring membership in generic clients.
     * @param allowed - whether the current identity may read model inputs.
     * @param ownerKey - verified membership owner, or null while unavailable.
     * @param generation - access lifecycle token, unchanged by ordinary display refresh.
     * @returns whether previous catalog and selection operations were invalidated.
     */
    setReadAccess(allowed, ownerKey, generation) {
        const previous = this.access;
        if (previous.allowed === allowed && previous.ownerKey === ownerKey && previous.generation === generation)
            return false;
        this.access = { allowed, ownerKey, generation };
        this.resetGeneration();
        return true;
    }
    /**
     * Invalidate the loaded catalog; the next explicit menu read reloads it.
     * @param clear - whether values from the previous Host generation must be hidden.
     */
    invalidate(clear = false) {
        this.generation += 1;
        this.inflight = undefined;
        const value = clear ? null : this.store.getSnapshot().value;
        this.store.set({ value, status: 'idle', error: null });
    }
    /** Invalidate and reload the catalog after a Host-side model input changes. */
    refresh() {
        this.invalidate();
        if (this.access.allowed)
            void this.load().catch(() => { });
    }
    /** Clear Host-specific values and load the replacement Host generation. */
    resetGeneration() {
        this.reasoning.clear();
        this.invalidate(true);
        if (this.access.allowed)
            void this.load().catch(() => { });
    }
}
//# sourceMappingURL=catalog.js.map