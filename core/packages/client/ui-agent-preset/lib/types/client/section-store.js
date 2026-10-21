import { createSnapshotStore } from '@deepseek-ai/dsh-client-store';
import { writeDefaultPreset } from "./settings-store.js";
const INITIAL = { status: 'idle', error: null, saving: false, rows: [], view: null };
const message = (error) => error instanceof Error ? error.message : String(error);
/** Loads the roster, writes the default, and reads one composition at a time. */
export class AgentPresetSectionController {
    ctx;
    /** Observable roster, selection and viewer state. */
    store = createSnapshotStore(INITIAL);
    loading;
    viewRequest = 0;
    constructor(ctx) {
        this.ctx = ctx;
    }
    set(patch) { this.store.set({ ...this.store.getSnapshot(), ...patch }); }
    /** Refresh the roster; concurrent calls share one read.
     * @returns Once the roster read settles.
     */
    load() {
        return this.loading ??= this.readRoster().finally(() => { this.loading = undefined; });
    }
    async readRoster() {
        try {
            const result = await this.ctx.remote.agentPresets.list();
            if (!result.ok)
                throw new Error(result.error.message);
            this.set({ status: 'ready', error: null, rows: result.value.presets });
        }
        catch (error) {
            this.set({ status: 'error', error: message(error) });
        }
    }
    /** Open one preset's declared composition in the viewer.
     * @param id Preset to read.
     * @returns Once the read settles; a current failure lands in `error`, while a read superseded by close or another read is ignored.
     */
    async view(id) {
        const request = ++this.viewRequest;
        this.set({ error: null, view: null });
        try {
            const result = await this.ctx.remote.agentPresets.read(id);
            if (request !== this.viewRequest)
                return;
            if (!result.ok)
                throw new Error(result.error.message);
            const { name, content } = result.value;
            this.set({ view: { id, title: name ?? id, content } });
        }
        catch (error) {
            if (request === this.viewRequest)
                this.set({ error: message(error) });
        }
    }
    /** Close the viewer. */
    closeView() { this.viewRequest++; this.set({ view: null }); }
    /** Set the default and synchronize the current blank task when supplied.
     * @param id Selected default.
     * @param sync Blank-session synchronization callback.
     * @returns Once saved and refreshed.
     */
    async makeDefault(id, sync) {
        await this.save(() => writeDefaultPreset(this.ctx, id), sync);
    }
    async save(write, sync) {
        if (this.store.getSnapshot().saving)
            return;
        this.set({ saving: true, error: null });
        try {
            const error = await write();
            await this.load();
            if (error !== undefined)
                throw new Error(error);
            const selected = this.store.getSnapshot().rows.find(row => row.isDefault);
            if (selected !== undefined) {
                const error = await sync?.(selected.id);
                if (error !== undefined)
                    throw new Error(error);
            }
        }
        catch (error) {
            this.set({ error: message(error) });
        }
        finally {
            this.set({ saving: false });
        }
    }
}
//# sourceMappingURL=section-store.js.map